import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import { Prisma, type ManagedRunner, type PrismaClient } from '@prisma/client';
import {
  MANAGED_RUNNER_CAPACITY_UNAVAILABLE,
  MODEL_UNAVAILABLE,
  type ManagedRunnerReason,
} from '@orbit/shared';

import { syncCloudMachineRecordOnly, teamWithoutPlanWhere } from '../accounts/billing-running';
import { billingEnabled, billingLimitsEnforced } from '../accounts/billing-switch';
import { ACCOUNT_OFF } from '../auth/disabled-accounts';
import { generateToken, sha256 } from '../common/crypto.util';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { issueDriveMountCredential, revokeDriveMountCredentials } from '../drive/drive-mount-credential';
import type { PrismaService } from '../prisma/prisma.service';
import { CLEARED_RUNNING_WORK } from '../sessions/running-work';
import { turnStateFilter } from '../sessions/session-turn-state';
import type { ManagedKubeClient } from './kube-client';
import { KubernetesBackend } from './kubernetes-backend';
import {
  ManagedFirewallNotEnforced,
  ManagedInstanceLimit,
  ManagedRunnerConflict,
  ManagedVolumeHeld,
  type ManagedCredential,
  type ManagedImageChannel,
  type ManagedInstance,
  type ManagedRunnerBackend,
  type ManagedVolume,
  type ManagedVolumeBacking,
  type VerifiedVolume,
} from './managed-runner-backend';
import {
  capacityShortMessage,
  computeOf,
  exceedsBudget,
  readCapacityPool,
  readReservation,
  releaseCapacity,
  reserveCapacity,
  shortDimensions,
  storageText,
  syncCapacityPool,
  type CapacityPool,
  type ComputeAmounts,
  type ManagedRunnerReservation,
  type StorageAmounts,
} from './managed-runner-capacity';
import { ownerAccountDisabled, ownerPlanNotStarted } from './managed-runner-eligibility';
import { fencedStorageDaemon, stopProofFor, wasOutOfMemoryStop, type ManagedRunnerPredecessor, type ManagedRunnerStopProof } from './managed-runner-fencing';
import type { ManagedRunnerProfile } from './managed-runner-profile';
import { MANAGED_RUNNER_UNSCHEDULABLE, ownSize, pendingResize, sizeText, unschedulableMessage, withCloudMachineTier, type ManagedRunnerSizeAmounts } from './managed-runner-size';
import { freshInstanceReport, noUserWork, workloadIdle, type StoredManagedWorkload } from './managed-runner-sleep';
import { acceptsBetaUpdates, heldBetaVersion, runsNewerBeta } from './managed-runner-beta';
import { ownerUpdateDrain, ownerUpdatePending } from './managed-runner-status';
import { SANDBOX_UNSCHEDULABLE_AFTER_MS } from './sandbox-queue';
import { readVolumeMeasurement, type VolumeMeasurement } from './managed-runner-storage';
import type { ManagedVolumePool, VolumePoolRow } from './managed-volume-pool';
import { managedKeySupply, managedRuntimeSupply, managedTrialSupply, type ManagedSupplyRunner } from './managed-runner-supply';
import {
  MANAGED_RUNNER_VOLUME_SWITCHED_ACTIVITY,
  ManagedVolumeSwitchRefused,
  ManagedVolumeSwitchRevisionMoved,
  recordedVolume,
  volumeSwitchStateProblem,
  type ManagedVolumeSwitchOutcome,
  type ManagedVolumeSwitchRequest,
  type SwitchedVolume,
  type VolumeSwitchCheck,
} from './managed-runner-volume-switch';
import { managedRunnerWaitingWork, managedRunnerWork, OWNER_NOT_DISABLED, ownerMayWakeWhere, recordManagedDemand, sleepingRunnersWithDemand } from './managed-runner-work';
import { machinePerson } from './team-machines';
import { loginsFor, RUNNER_LOGINS } from '../providers/runner-logins';
import { RUNNER_BEATS, RUNNER_SILENT_AFTER_MS, runnerLastBeatAt } from '../runners/runner-presence';

const REPEATED_OOM_REASON = 'Stopped because the machine ran out of memory twice while this turn was running. Send a message to continue.';

/**
 * The managed runner manager: drives one mapping's data volume and instance towards its desired
 * state (docs/managed-runner-design.md, "Identity and durable mapping" and "Management and execution
 * states"). The persisted mapping is the work queue — a pass reads the row, observes the backend by
 * deterministic name and takes at most one step at a time, each committed as a compare-and-set on
 * the row's `revision` under this replica's lease — so a restart, a second replica or a lost reply
 * resumes from what is recorded and what is observed, never from memory.
 *
 * Every infrastructure call goes through the run backend (managed-runner-backend.ts):
 * KubernetesBackend (a Ceph RBD PVC, a bootstrap Secret, a bare Pod) or DockerBackend (a local
 * volume, a credential file and a container, through the restricted Docker channel). What is decided
 * here — the states, admission, the single-writer gate, wake, sleep and a disabled owner's runner —
 * is the same for every backend, and a manager drives only the mappings its own backend made
 * (`managed_runner.backend`): another backend's are left as they are, as the switch off leaves them.
 *
 * This version provisions: REQUESTED → PROVISIONING (data volume, the storage it is bound to and its
 * handle, the bootstrap credential of the generation and the runner credential it carries) →
 * STARTING (the one instance of the current generation, until the runner row has a fresh heartbeat
 * reporting a runtime installed and signed in, or one installed that a model key of the owner's own
 * runs on — the runtime, or the key's slug, is what READY records as `initialProvider`; without either,
 * OpenCode for free-trial sessions while ORBIT_OPENCODE_FREE_TRIAL_CLOUD is on (`managedTrialSupply`);
 * without any it reports MODEL_UNAVAILABLE) → READY; and FAILED, with a structured cause, when the attempt
 * budget is spent or what the backend holds is not what the mapping recorded. It never deletes a
 * runner row or a workspace, and a data volume only for a purged account (`deleteForClosedAccount`). The only objects it removes, always by UID, are an
 * instance whose host reported it stopped, when it is replaced or put to sleep, and the bootstrap
 * credential of a generation the gate has retired.
 *
 * The single-writer gate (docs/managed-runner-design.md, "Single Pod and single writer protection")
 * is `replacePredecessor`: generation N+1 — a new credential, a new instance — is issued only after
 * the recorded instance of generation N is proven stopped. Proof is its host's report that every
 * process of that instance UID stopped, or an operator's fencing receipt bound to that instance and
 * volume (managed-runner-fencing.ts); either way the instance object must be gone and nothing may
 * still hold the volume — for a direct-attached one, the record of its storage daemon says that daemon
 * stopped, or the receipt covers it (`storageDaemonStop`). An instance that vanished or was replaced unobserved, a stale heartbeat or
 * an expired lease is not proof: the mapping goes FENCING, its predecessor's credential stops working
 * at once, its disk is kept, and it waits for the proof. No instance is created at all until the
 * backend shows its single-instance guard in force.
 *
 * Capacity, wake and sleep (docs/managed-runner-design.md, "Provisioning retry wake and sleep" and
 * "Resource admission model supply and isolation"):
 *
 *   - Admission, before any resource exists, reserves the mapping's share of the environment's
 *     fixed budget (managed-runner-capacity.ts) in the transaction that moves it on: storage once,
 *     for as long as its volume exists; compute until its instance is proven stopped. No room is
 *     WAITING_CAPACITY, with the reason and a retry time; a release anywhere in the pool moves the
 *     pool's revision and every waiting intent looks again, oldest first. Nothing is deleted,
 *     evicted or resized to make room.
 *   - Sleep: a READY runner the records show nothing for (managed-runner-work.ts), whose authorized
 *     instance reports no turn, job, operation or unflushed event and has been idle the profile's
 *     idle interval, drains: claims stop, the instance is asked — in its heartbeat — to stop, and
 *     accepts only while it is still idle and no demand has come; the acceptance and calling the
 *     drain off exclude each other on the row. It then exits on its own, and its host's report of
 *     that stop is the stop proof the single-writer gate needs: the instance object is released by
 *     UID, the volume is released, the generation advances and only then is compute released.
 *     Runner row, workspace, data volume and data stay; SLEEPING.
 *   - Wake: demand (managed-runner-demand.ts, or the sweep below) desires RUNNING again; a sleeping
 *     mapping goes back through admission and provisioning, which adopt the recorded volume and the
 *     same runner row, and starts the next generation's instance on them.
 *
 * A mapping whose owner an administrator disabled is driven to sleep and never towards READY
 * (`whileDisabled`): nothing is created for it, its instance drains and stops through the same gate a
 * sleep goes through, and demand does not wake it until the account is enabled again.
 *
 * Recovery (docs/managed-runner-design.md, "Implementation record: failure recovery and visibility"):
 *
 *   - An instance that stops unasked with its host's report of the stop — a crash, its memory limit,
 *     its host or Docker restarting — is started again by itself: the next generation on the same
 *     volume and runner, through the same gate, within `maxAttempts` and the backoff (`terminated`).
 *     A crash loop still ends FAILED, and is then tried again by itself on a slow, growing backoff
 *     (15 min up to 6 h) while work is waiting for it, through the same gate (`fail`, `crashRetried`);
 *     a cause that needs an operator stays FAILED. Every such stop is logged; running out of memory
 *     and an eviction for full temporary storage have reasons of their own for the owner. The commit
 *     that records the stop also marks the runner row OFFLINE (`commit`'s `runnerOffline`), so its
 *     machine reads offline at once rather than by its heartbeat's age.
 *   - An instance that never ran because the storage daemon of its direct-attached volume failed to start is stopped
 *     and started again the same way: that daemon's record is sealed STOPPED, a generation's daemon starts at most
 *     once, and so no wait on the instance can end (`whileMounting`). While such a volume does not mount, the reason
 *     its host gives is on the mapping (VOLUME_NOT_MOUNTED).
 *   - The owner is told it is restarting (POD_RESTARTING, POD_RESTARTING_OUT_OF_MEMORY,
 *     POD_RESTARTING_STORAGE_FULL, POD_RESTARTING_VOLUME_FAILED) until it is READY. A wait on the way — its predecessor's volume detaching, a volume held, the environment's
 *     cap, a transient error — is said while it lasts and carries that reason, which comes back once
 *     the wait is over (`waitReason`).
 *   - No instance is created on a volume something else holds, a backup's helper container say: it
 *     waits until the volume is free (VOLUME_IN_USE), as for a predecessor's volume still detaching.
 *     A host at its cap on instances makes it wait for room the same way (CONTAINER_LIMIT), and so does
 *     a Docker host whose firewall for managed runners is not in force (FIREWALL_NOT_ENFORCED).
 *   - With `imageAgreement` (Kubernetes), no instance is created while another live apiserver process pins
 *     another runner image, as during a deploy's overlap, when the webhook may be answered under the other
 *     pin (docs/managed-runner-image-skew-design.md). It waits as for a held volume (RUNNER_IMAGE_SKEW):
 *     no attempt spent, no startup deadline running, and a fresh deadline once the processes agree. A read
 *     that fails creates and writes nothing; the next pass reads again (`imageSkew`). Nor, while they
 *     disagree, is a READY instance rolled, or an Update Now completed or acted on (`rollWhenIdle`,
 *     `ownerUpdate`): the gate writes nothing to a READY mapping, so the process on the older pin does not
 *     roll back an instance the newer one made. A disagreement that stands is logged as an error, whichever
 *     of these gates meets it, once per process and no more often than hourly (`noteSkew`).
 *   - A FAILED mapping whose recorded volume was missing is looked at again, and becomes retryable
 *     once that very volume is back (`volumeBack`).
 *   - On a server that takes the runner daemon's calls over the runner link alone, a runner from before
 *     the link client is never heard again, and a sleep needs its telemetry. A READY instance of a
 *     previous image that has been silent past PREVIOUS_IMAGE_SILENCE_MS is asked to stop, where its host
 *     reports every stop (`stopSilentPrevious`, Docker); the host's report of that stop starts the next
 *     generation from the current image, as after a crash. Silence alone, on the current image, still
 *     authorizes nothing.
 *   - On a backend that moves instances onto its current image (`rollImage`, Kubernetes and Docker), a READY instance
 *     of a previous image is drained as for sleep once it is idle, and woken at once as the next generation
 *     on the current image (`rollPreviousImage`): an upgrade's new runner image reaches every runner
 *     without cutting short anything in flight.
 *   - Where the backend pins a stable release's image besides (`stableImage`, Kubernetes' `runner.stableImage`), an
 *     account without Beta updates has its instances made from it, rolled onto it and updated onto it; the others
 *     stay on `rollImage` (`imageChannel`, docs/runner-beta-updates-design.md §3). Its runner that last reported a
 *     beta newer than that stable release stays on `rollImage` until a stable release overtakes the beta (decision B1:
 *     a held runner is never moved back). Without one, such an account's idle runner is rolled onto no beta and
 *     offered no Update Now for one (`rollAllowedImage`, decision A1).
 *   - A backend that cannot be reached at all — no request got to it: the Kubernetes API server or
 *     the Docker channel down, restarting or cut off — spends no attempt in any state (`unreachable`),
 *     any more than a held volume does: the budget counts tries that failed, and an outage lasts as
 *     long as it lasts. One that answers with a transient failure still spends one while provisioning.
 *   - On Kubernetes, where a claim's UID cannot be recreated, an administrator can switch an asleep or
 *     failed mapping to a volume restored under the runner's name, once the manager has verified it
 *     and that the recorded one is no longer in use (`switchVolume`): recorded, with an audit row.
 *
 * Left to the work that follows: deletion.
 */

/** Where a pass got to. */
export type ReconcileOutcome =
  /** Another replica holds the lease. */
  | 'LEASED_ELSEWHERE'
  /** The row changed under this pass; the next pass starts from the new revision. */
  | 'SUPERSEDED'
  /** Nothing to do until the backend or the runner moves (volume binding, instance start, heartbeat). */
  | 'WAITING'
  /** A transient failure: the next attempt is scheduled. */
  | 'BACKOFF'
  | 'READY'
  | 'FAILED'
  /** The recorded instance's stop is not proven: nothing replaces it until it is. */
  | 'FENCING'
  /** The environment's budget has no room: it looks again at its retry time or on a release. */
  | 'WAITING_CAPACITY'
  /** Draining to sleep: waiting for the instance to accept and stop. */
  | 'DRAINING'
  /** Compute stopped and released; the volume and identity kept. */
  | 'SLEEPING'
  /** A state this version does not drive (deletion), or a mapping with nothing to do. */
  | 'IDLE'
  | 'NOT_FOUND';

export interface ManagedRunnerManagerOptions {
  /** This replica's lease identity. */
  holder?: string;
  now?: () => Date;
  random?: () => number;
  log?: Pick<Logger, 'warn' | 'error'>;
  /**
   * Whether this server takes the runner daemon's calls over the runner link alone (docs/runner-link-design.md
   * §11.3, §13), so that a runner from before the link client is not heard at all. Asked only of a silent READY
   * instance of a previous image (`stopSilentPrevious`). Absent: link-only, as every build is once the cut-over's
   * switch is gone; while it exists, the runtime passes it (managed-runner-runtime.ts).
   */
  linkOnly?: () => boolean | Promise<boolean>;
  /**
   * Drive only the mappings of the backend's own location (`backend.location`: cluster key and namespace), not
   * every mapping of its backend: one manager per Docker channel host, each its own location
   * (managed-runner-runtime.ts). Absent or false: every mapping of the backend, as a single-host server does.
   */
  ownLocationOnly?: boolean;
  /**
   * Whether every live apiserver process pins this one's runner image (`runnerImageAgreement`), read afresh before
   * each instance is created, each image roll and each pass over a pending Update Now; while they disagree, nothing is
   * created (RUNNER_IMAGE_SKEW), rolled or updated. Passed on Kubernetes only (managed-runner-runtime.ts). Absent: no
   * gate, as on Docker and in a manager built by hand.
   */
  imageAgreement?: () => Promise<RunnerImageAgreement>;
  /**
   * The environment's pool of blank data volumes (Tier 5A, managed-volume-pool.ts), present when its profile keeps one
   * (Kubernetes only): a new mapping's claim is bound to one of its volumes when one is READY, and on demand when none
   * is. The worker's passes keep it filled (`replenishVolumePool`). Absent: every volume on demand, as before it.
   */
  volumePool?: ManagedVolumePool;
}

/** What `imageAgreement` answers: whether the live processes agree, and those that pin another image. */
export interface RunnerImageAgreement {
  agreed: boolean;
  others: Array<{ id: string; image: string | null }>;
}

/** How long a skew stands before it is logged as an error, and how often that error is logged again. */
const IMAGE_SKEW_ERROR_AFTER_MS = 10 * 60_000;
const IMAGE_SKEW_ERROR_EVERY_MS = 60 * 60_000;

/** The disagreeing processes and what each pins, for the log. */
const skewPeers = (others: RunnerImageAgreement['others']) => others.map((other) => `${other.id} (${other.image ?? 'no pin'})`).join(', ');

/**
 * How long a READY instance of a previous image must have been silent before, on a link-only server, it is stopped
 * so that the next generation starts from the current image (`stopSilentPrevious`): the reaper's hold on the silence
 * of a mass disconnection's runners, MASS_DISCONNECT_HOLD_MS (realtime/reaper.service.ts; a spec holds the two equal).
 * After an upgrade every running container is of a previous image, and an outage shorter than that — a gateway, an
 * apiserver or the database restarting, the network cut for the ten minutes the runner link's drills cut it — leaves
 * them all silent at once. Past it the reaper reaps the runner's sessions anyway.
 */
export const PREVIOUS_IMAGE_SILENCE_MS = RUNNER_SILENT_AFTER_MS + 10 * 60_000;

/** The row moved on under this pass. */
class Superseded extends Error {}

/** The pool had no room: the admission transaction is rolled back whole. */
class CapacityRefused extends Error {}

/** The client-safe sentence for each cause. Raw infrastructure errors stay in the server log. */
const REASONS: Record<string, { message: string; retryable: boolean }> = {
  TRANSIENT: { message: 'A transient infrastructure error interrupted provisioning; it is retried automatically.', retryable: true },
  RETRY_EXHAUSTED: {
    message: 'Provisioning kept failing on transient infrastructure errors and stopped. It is tried again by itself later while work is waiting for it, and a retry tries it now.',
    retryable: true,
  },
  STARTUP_TIMEOUT: { message: 'The runner did not report in before its startup deadline. It can be retried.', retryable: true },
  [MODEL_UNAVAILABLE]: {
    message: 'The runner is up, but none of its runtimes is signed in and none of your model keys runs on it, so it cannot start a session. Sign one in, or add a model key, from the Machines & models page; it waits for one and becomes ready by itself.',
    retryable: true,
  },
  POD_RESTARTING: {
    message: 'The runner instance stopped, so it is being started again on the same data volume. Messages sent meanwhile wait for it.',
    retryable: true,
  },
  POD_RESTARTING_OUT_OF_MEMORY: {
    message: 'The runner ran out of memory and stopped, so it is being started again on the same data volume. Messages sent meanwhile wait for it.',
    retryable: true,
  },
  POD_RESTARTING_STORAGE_FULL: {
    message: 'The runner filled its temporary storage and was stopped, so it is being started again on the same data volume. Messages sent meanwhile wait for it.',
    retryable: true,
  },
  POD_RESTARTING_VOLUME_FAILED: {
    message: "The runner's data volume could not be opened, so the runner is being started again on the same volume. Messages sent meanwhile wait for it.",
    retryable: true,
  },
  VM_LAUNCH_CONFIG: {
    message: 'The VM runner could not start because its launcher configuration is invalid. An operator needs to fix the configuration.',
    retryable: false,
  },
  VM_VOLUME_SIGNATURE: {
    message: 'The VM runner refused the data volume because its filesystem signature was unexpected. An operator needs to inspect the volume.',
    retryable: false,
  },
  POD_TERMINATED: {
    message: 'The runner instance stopped too often to be started again at once. It is started again by itself later while work is waiting for it, and a retry starts it now; the data volume is kept.',
    retryable: true,
  },
  POD_OUT_OF_MEMORY: {
    message: 'The runner kept running out of memory, so it is not started again at once. It is started again by itself later while work is waiting for it, and a retry starts it now; the data volume is kept. If it keeps happening, an operator can give runners more memory.',
    retryable: true,
  },
  POD_STORAGE_FULL: {
    message: 'The runner kept filling its temporary storage and being stopped, so it is not started again at once. It is started again by itself later while work is waiting for it, and a retry starts it now; the data volume is kept.',
    retryable: true,
  },
  POD_VOLUME_FAILED: {
    message: "The runner's data volume kept failing to open, so the runner is not started again at once. It is started again by itself later while work is waiting for it, and a retry starts it now; the data volume is kept.",
    retryable: true,
  },
  KUBERNETES_FORBIDDEN: { message: 'The cluster refused the manager. An operator has to check its permissions; then it can be retried.', retryable: true },
  KUBERNETES_ADMISSION_REFUSED: {
    message: "The cluster's admission check refused the runner's instance, so it was not started. An operator has to read the refusal in the server log; then it can be retried.",
    retryable: true,
  },
  KUBERNETES_REJECTED: { message: 'The cluster rejected a managed runner object. An operator has to check the environment; then it can be retried.', retryable: true },
  KUBERNETES_QUOTA_EXCEEDED: {
    message: "The cluster's resource quota for managed runners has no room for this runner, so it is not started yet. It starts by itself once there is room, as when another runner goes to sleep or an operator raises the quota.",
    retryable: false,
  },
  PVC_CONFLICT: { message: "A data volume under this runner's name is not the recorded one, so nothing was replaced. An operator has to review it.", retryable: false },
  PVC_MISSING: { message: "This runner's recorded data volume is gone. No empty volume is created in its place; an operator has to review it.", retryable: false },
  PVC_RESTORED: { message: "This runner's data volume is back as it was recorded. A retry starts the runner on it.", retryable: true },
  PV_CONFLICT: { message: "The storage behind this runner's data volume is not the recorded one. An operator has to review it.", retryable: false },
  SECRET_CONFLICT: { message: "The runner's bootstrap credential object is not the expected one. An operator has to review it.", retryable: false },
  SECRET_MISSING: { message: "The runner's bootstrap credential is gone while an instance exists. No new credential is issued under it; an operator has to review it.", retryable: false },
  POD_CONFLICT: { message: "An instance under this runner's name is not the expected one. An operator has to review it.", retryable: false },
  PREDECESSOR_STOP_UNPROVEN: {
    message: 'The previous runner instance is gone, and nothing proves it stopped, so no new instance is started and the data volume is kept. It waits for proof that it stopped or for an operator’s fencing receipt.',
    retryable: false,
  },
  POD_REPLACED: {
    message: 'An instance this runner did not authorize holds its name, so no new instance is started and the data volume is kept. It waits for proof that the previous one stopped or for an operator’s fencing receipt.',
    retryable: false,
  },
  FENCING_RECEIPT_INVALID: {
    message: 'A fencing receipt was found, but it is incomplete or names another instance or volume, so it was not accepted. An operator has to correct it.',
    retryable: false,
  },
  VOLUME_STILL_ATTACHED: {
    message: 'The previous instance has stopped and its data volume is still detaching. The next instance starts once it is detached.',
    retryable: false,
  },
  STORAGE_DAEMON_NOT_STOPPED: {
    message: 'The previous instance has stopped, but its data volume is not confirmed released yet. The next instance starts once it is.',
    retryable: false,
  },
  VOLUME_NOT_MOUNTED: {
    message: "The runner's data volume cannot be opened yet, so the runner has not started. It is tried again by itself.",
    retryable: false,
  },
  VOLUME_IN_USE: {
    message: "Something else is using this runner's data volume, such as a backup, so the runner is not started on it yet. It starts once the volume is free.",
    retryable: false,
  },
  RUNNER_IMAGE_SKEW: {
    message: 'A new version of Orbit is being deployed, so this runner starts once it is in place.',
    retryable: false,
  },
  ADMISSION_GUARD_MISSING: {
    message: 'The single-Pod admission guard is not in force in this environment, so no instance is started. An operator has to install it; then it can be retried.',
    retryable: true,
  },
  ADMISSION_GUARD_UNVERIFIED: {
    message: 'Whether the single-Pod admission guard is in force could not be established, so no instance is started. An operator has to check it; then it can be retried.',
    retryable: true,
  },
  SLEEP_STOP_OVERDUE: {
    message: 'The runner accepted going to sleep but has not stopped yet. It is not forced: it stops once its own drain finishes, and new work wakes it again afterwards.',
    retryable: false,
  },
  SLEEP_STOP_FORCED: {
    message: 'The runner accepted going to sleep but did not stop within its drain time, so it is being stopped. New work wakes it again afterwards.',
    retryable: false,
  },
  DOCKER_CHANNEL_FORBIDDEN: { message: 'The Docker channel refused the manager. An operator has to check its token; then it can be retried.', retryable: true },
  DOCKER_CHANNEL_REFUSED: { message: 'The Docker channel refused a managed runner request. An operator has to check the environment; then it can be retried.', retryable: true },
  DOCKER_CHANNEL_MISMATCH: {
    message: 'The Docker channel serves another deployment, image or limits than this server expects. An operator has to align them; then it can be retried.',
    retryable: true,
  },
  CONTAINER_GUARD_MISSING: {
    message: "The Docker channel admitted a second container for a runner's volume, so no instance is started. An operator has to check the channel; then it can be retried.",
    retryable: true,
  },
  CONTAINER_GUARD_UNVERIFIED: {
    message: "Whether the Docker channel's single-container guard is in force could not be established, so no instance is started. An operator has to check it; then it can be retried.",
    retryable: true,
  },
  VOLUME_OVER_LIMIT: {
    message: "This runner's data volume is over its disk limit, so no instance is started on it. An operator has to free space on it or raise its limit; then it can be retried.",
    retryable: true,
  },
  CONTAINER_LIMIT: {
    message: 'The Docker host has as many runner containers as it allows, so this runner is not started yet. It starts by itself once one of them is removed, as when another runner goes to sleep.',
    retryable: false,
  },
  FIREWALL_NOT_ENFORCED: {
    message: "The Docker host's firewall for managed runners is not in force, so this runner is not started yet. It starts by itself once an operator has the firewall running again.",
    retryable: false,
  },
};

/**
 * The waits for room (`waitForRoom`): a create the environment refused for now — its cap, or on Docker its
 * firewall for managed runners not in force — made again once it would be admitted.
 */
const ROOM_WAITS: ReadonlySet<string> = new Set(['CONTAINER_LIMIT', 'KUBERNETES_QUOTA_EXCEEDED', 'FIREWALL_NOT_ENFORCED', MANAGED_RUNNER_UNSCHEDULABLE]);

/**
 * The slow tier (`fail`, `crashRetried`): a retryable failure, once the fast attempts are spent, is tried again by
 * itself after 15 minutes, then 30, 1 h, 2 h, 4 h and at most 6 h, while work is waiting for the runner.
 */
const SLOW_RETRY_BASE_MS = 15 * 60_000;
const SLOW_RETRY_MAX_MS = 6 * 3_600_000;

/** The slow tier's wait before its try `slow` (0 the first). */
export function slowRetryDelayMs(slow: number): number {
  return Math.min(SLOW_RETRY_MAX_MS, SLOW_RETRY_BASE_MS * 2 ** Math.max(0, slow));
}

/**
 * A runner that ran this long after its last restart without stopping starts its attempt count again at its next
 * stop (`ranSinceRestart`), as one that stayed READY for twice the longest backoff does (`stoodUp`).
 */
export const ATTEMPT_RESET_MS = 3_600_000;

/** A reason an automatic restart stands under (`terminated`). */
function restartingReason(reason: unknown): boolean {
  const code = (reason as { code?: unknown } | null | undefined)?.code;
  return code === 'POD_RESTARTING' || code === 'POD_RESTARTING_OUT_OF_MEMORY' || code === 'POD_RESTARTING_STORAGE_FULL'
    || code === 'POD_RESTARTING_VOLUME_FAILED';
}

/** How a step's commit is written: `runnerOffline`, it records a proven stop, so the runner row is marked OFFLINE with it. */
interface CommitOptions {
  runnerOffline?: boolean;
  interruptSessions?: boolean;
}

export function managedRunnerReason(code: string): ManagedRunnerReason {
  const known = REASONS[code];
  return { code, message: known?.message ?? 'The managed runner could not be provisioned.', retryable: known?.retryable ?? false };
}

/** The reason `code` with why the volume did not open (`mountFailure`, already fit to show) in its sentence. */
function volumeReason(code: string, cause: string): ManagedRunnerReason {
  const reason = managedRunnerReason(code);
  return { ...reason, message: `${reason.message} Cause: ${cause}` };
}

/** Transient provisioning/starting wait reasons eligible for bounded fast re-kick in ManagedRunnerWorker. */
export type TransientWaitKind =
  | 'PVC_UNBOUND'
  | 'PV_UNREADABLE'
  | 'CREDENTIAL_REMOVING'
  | 'DRIVE_MOUNT_PENDING'
  | 'INSTANCE_REMOVING'
  | 'AWAITING_RUNNING'
  | 'AWAITING_HEARTBEAT';

/**
 * A cheap read of whether the condition a transient wait waits on has cleared (`volumeReady` for a volume wait), which
 * the worker repeats between passes so the mapping is driven on as soon as it holds rather than at the next poll.
 */
export type TransientWaitClearance = () => Promise<boolean>;

/**
 * What a step decided: stop the pass with an outcome, or go on from the row it committed. `verified`, given with the
 * row that just entered STARTING, is the volume and storage the same step read and checked a moment ago: the next
 * step of the same pass starts the instance on them rather than reading them again (`starting`).
 */
type Step = { done: ReconcileOutcome; transientWait?: TransientWaitKind; cleared?: TransientWaitClearance } | { next: ManagedRunner; verified?: VerifiedVolume };

/**
 * Every promise settled, then the first rejection in the order given thrown, or the values: reads and writes sent side
 * by side, of which none is left running, and none of whose failures goes unhandled, once the caller decides.
 */
async function settledInOrder<T extends readonly unknown[] | []>(work: T): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> {
  const settled = await Promise.allSettled(work);
  for (const result of settled) if (result.status === 'rejected') throw result.reason;
  return settled.map((result) => (result as PromiseFulfilledResult<unknown>).value) as unknown as { -readonly [K in keyof T]: Awaited<T[K]> };
}

/** The states a RUNNING desire drives towards READY (and READY itself, watched). */
const ACTIVE_STATES = ['REQUESTED', 'PROVISIONING', 'STARTING', 'READY', 'FENCING'] as const;
/** The states a disabled owner's mapping is driven to sleep from, or kept asleep or fenced in. */
const DRIVEN_WHILE_DISABLED: ReadonlySet<ManagedRunner['managementState']> = new Set([
  'REQUESTED', 'WAITING_CAPACITY', 'PROVISIONING', 'STARTING', 'READY', 'DRAINING', 'SLEEPING', 'FENCING',
]);
/**
 * The states in which a pass only looks at what runs (and, draining, asks the host to stop or remove
 * what has stopped; failed, looks for a missing volume). A backend that does not answer there says
 * nothing about the runner: no attempt of the provisioning budget is spent and nothing is failed —
 * the next pass looks again. A restart of the Docker channel, or a Kubernetes API blip, leaves an up
 * or draining runner as it was.
 */
const OBSERVING_STATES: ReadonlySet<ManagedRunner['managementState']> = new Set(['READY', 'DRAINING', 'FENCING', 'FAILED']);
/** A pass takes at most this many steps; the worker's next pass continues. */
const MAX_STEPS_PER_PASS = 12;
/** Sleeping mappings the demand sweep wakes per pass. */
const SWEEP_BATCH = 50;
/** How often `releaseAbandonedStopReports` reads the instances of the mappings no pass drives. */
const ABANDONED_SWEEP_INTERVAL_MS = 60_000;

/** The drain was called off: why, for the log. */
type DrainAbort = 'DEMAND' | 'WORK' | 'RUNNER_BUSY' | 'TELEMETRY_MISSING' | 'NOT_ACKNOWLEDGED';

export class ManagedRunnerManager {
  readonly holder: string;
  /** Where instances run: every infrastructure call this manager makes. */
  readonly backend: ManagedRunnerBackend;
  /** The clock this manager judges everything by; an owner's sleep request is stamped on it too. */
  readonly now: () => Date;
  private readonly random: () => number;
  private readonly log: Pick<Logger, 'warn' | 'error'>;
  private readonly linkOnly: () => boolean | Promise<boolean>;
  private readonly imageAgreement?: () => Promise<RunnerImageAgreement>;
  /** The blank data volumes a new mapping's claim may be bound to (`ManagedRunnerManagerOptions.volumePool`). */
  private readonly volumePool?: ManagedVolumePool;
  /** Since when this process's reads, at any gate, have found the processes disagreeing, and when `noteSkew` last logged it. */
  private skewSince: Date | null = null;
  private skewErrorAt: Date | null = null;
  /** Why the mount failures could not be read, as last logged (`mountFailure`). */
  private mountFailureUnread: string | null = null;
  /** This environment's capacity pool, created or brought to the backend's totals once per process. */
  private pool?: Promise<string>;
  /** When `releaseAbandonedStopReports` last read them. */
  private abandonedSweptAt?: number;
  /** Which mappings are this manager's: its backend's, and with `ownLocationOnly` its location's only. */
  readonly scope: { backend: string; clusterKey?: string; namespace?: string };
  /**
   * Called when `reconcile` ends in WAITING on a transient provisioning/starting condition
   * (unbound PVC, unreadable backing PV, removing instance/credential, or STARTING awaiting Pod
   * Running/first heartbeat). Wired by ManagedRunnerWorker for bounded fast re-kick. `cleared`, given for a volume
   * wait on a backend that can answer it cheaply, says when the wait is over: the worker probes it and drives the
   * mapping at once when it holds (the PVC-Bound re-kick).
   */
  onTransientWait?: (mappingId: string, kind: TransientWaitKind, cleared?: TransientWaitClearance) => void;

  /** On `backend`, with the profile's lifecycle budgets. */
  constructor(prisma: PrismaService, backend: ManagedRunnerBackend, profile: Pick<ManagedRunnerProfile, 'lifecycle'>, options?: ManagedRunnerManagerOptions);
  /** On KubernetesBackend over `client` and `profile`: how every caller built a manager before backends. */
  constructor(prisma: PrismaService, client: ManagedKubeClient, profile: ManagedRunnerProfile, options?: ManagedRunnerManagerOptions);
  constructor(
    private readonly prisma: PrismaService,
    backend: ManagedRunnerBackend | ManagedKubeClient,
    private readonly profile: Pick<ManagedRunnerProfile, 'lifecycle'>,
    options: ManagedRunnerManagerOptions = {},
  ) {
    this.backend = 'name' in backend ? backend : new KubernetesBackend(backend, profile as ManagedRunnerProfile);
    this.holder = options.holder ?? randomUUID();
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? Math.random;
    this.log = options.log ?? new Logger('ManagedRunnerManager');
    this.linkOnly = options.linkOnly ?? (() => true);
    this.imageAgreement = options.imageAgreement;
    this.volumePool = options.volumePool;
    this.scope = options.ownLocationOnly
      ? { backend: this.backend.name, clusterKey: this.backend.location.clusterKey, namespace: this.backend.location.namespace }
      : { backend: this.backend.name };
  }

  /**
   * Whether the manager may ask the backend to stop an instance on its own account — an accepted sleep past its drain
   * time, a disabled owner's drain, a silent instance of a previous image — and not only for the owner's Update Now.
   */
  private get stopsUnasked(): boolean {
    return !!this.backend.stopInstance && !this.backend.ownerStopsOnly;
  }

  /** Whether a mapping is one this manager drives (`scope`). */
  owns(mapping: Pick<ManagedRunner, 'backend' | 'clusterKey' | 'namespace'>): boolean {
    const { backend, clusterKey, namespace } = this.scope;
    return mapping.backend === backend && (clusterKey === undefined || (mapping.clusterKey === clusterKey && mapping.namespace === namespace));
  }

  /**
   * The mappings a pass should visit now. A disabled owner's first, whatever their retry time: what
   * of theirs runs, is on its way up or still wants to wake is put to sleep (`whileDisabled`), and its
   * compute given back. Then work — every state that moves by itself, an intent waiting for capacity
   * once its retry time comes or the pool has moved since it was refused (oldest waiter first, so a
   * release is offered in the order the waits began), a drain, a wake — then the READY runners whose
   * instance and idleness each pass looks at, and last the FAILED ones whose recorded volume is
   * missing, to see whether it is back (`volumeBack`), or whose slow retry is due (`crashRetried`).
   */
  async dueMappings(limit: number): Promise<string[]> {
    const now = this.now();
    const due = { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] };
    const pool = await this.capacityPool();
    const scope = this.scope;
    const enforcedUnstarted = billingEnabled() && billingLimitsEnforced() ? [teamWithoutPlanWhere(now)] : [];
    const ownerHeldWhere: Prisma.AccountWhereInput = enforcedUnstarted.length > 0
      ? { OR: [ACCOUNT_OFF, ...enforcedUnstarted] }
      : ACCOUNT_OFF;
    const disabled = await this.prisma.managedRunner.findMany({
      where: {
        ...scope,
        owner: ownerHeldWhere,
        desiredState: { not: 'DELETED' },
        OR: [
          { managementState: { in: ['REQUESTED', 'WAITING_CAPACITY', 'PROVISIONING', 'STARTING', 'READY'] } },
          { managementState: 'SLEEPING', desiredState: 'RUNNING' },
        ],
      },
      orderBy: { stateEnteredAt: 'asc' },
      take: limit,
      select: { id: true },
    });
    const recordOnlyTeams = billingEnabled() && !billingLimitsEnforced()
      ? await this.prisma.managedRunner.findMany({
          where: {
            ...scope,
            owner: { kind: 'TEAM' },
            desiredState: { not: 'DELETED' },
            managementState: { in: ['REQUESTED', 'WAITING_CAPACITY', 'PROVISIONING', 'STARTING', 'READY'] },
          },
          orderBy: { stateEnteredAt: 'asc' },
          take: limit,
          select: { id: true },
        })
      : [];
    const waiting = await this.prisma.managedRunner.findMany({
      where: {
        ...scope,
        managementState: 'WAITING_CAPACITY',
        desiredState: 'RUNNING',
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }, { capacityRevision: null }, { capacityRevision: { lt: pool.revision } }],
      },
      orderBy: { stateEnteredAt: 'asc' },
      take: limit,
      select: { id: true },
    });
    const moving = await this.prisma.managedRunner.findMany({
      where: {
        ...scope,
        OR: [
          { desiredState: 'RUNNING', managementState: { in: ['REQUESTED', 'PROVISIONING', 'STARTING', 'FENCING'] }, ...due },
          // Demand cannot come for a disabled or unstarted-plan owner's fenced mapping: its proof is looked for anyway.
          { managementState: 'FENCING', owner: ownerHeldWhere, ...due },
          { managementState: 'DRAINING' },
          { managementState: 'SLEEPING', desiredState: 'RUNNING' },
          { managementState: 'READY', desiredState: 'SLEEPING' },
        ],
      },
      orderBy: { stateEnteredAt: 'asc' },
      take: limit,
      select: { id: true },
    });
    const watched = await this.prisma.managedRunner.findMany({
      where: { ...scope, desiredState: 'RUNNING', managementState: 'READY', ...due },
      orderBy: { updatedAt: 'asc' },
      take: limit,
      select: { id: true },
    });
    // A missing volume is looked for again; a failure for want of a login is taken up again (`loginWaitResumed`),
    // and so is a startup timeout whose instance has reported in since (`startupResumed`), and a retryable failure
    // whose slow retry is due (`crashRetried`, which tries it only while work is waiting).
    const missing = await this.prisma.managedRunner.findMany({
      where: {
        ...scope,
        managementState: 'FAILED',
        OR: [
          { lastError: { path: ['code'], equals: 'PVC_MISSING' } },
          { desiredState: 'RUNNING', lastError: { path: ['code'], equals: MODEL_UNAVAILABLE } },
          { desiredState: 'RUNNING', lastError: { path: ['code'], equals: 'STARTUP_TIMEOUT' } },
          { desiredState: 'RUNNING', nextAttemptAt: { lte: now }, lastError: { path: ['retryable'], equals: true }, ...ownerMayWakeWhere(now) },
        ],
      },
      orderBy: { updatedAt: 'asc' },
      take: limit,
      select: { id: true },
    });
    return [...new Set([...disabled, ...recordOnlyTeams, ...waiting, ...moving, ...watched, ...missing].map((row) => row.id))].slice(0, limit);
  }

  /**
   * The demand sweep: a sleeping mapping whose runner has work waiting in the records — a turn
   * queued, a landing, a merge, a due wakeup or retry, a sign-in — is asked to wake, as the hook would
   * have asked had it been reached (a replica that died between its commit and its hook, or work that
   * only a heartbeat carries). Answers how many were woken.
   */
  async sweepDemand(): Promise<number> {
    const now = this.now();
    const runners = await sleepingRunnersWithDemand(this.prisma, SWEEP_BATCH, now);
    for (const runnerId of runners) {
      const mapping = await recordManagedDemand(this.prisma, runnerId, now);
      if (mapping) this.log.warn(`managed runner ${mapping.id}: work waiting while it sleeps; waking it`);
    }
    return runners.length;
  }

  /**
   * The backstop for a deleted instance that nothing else would ever release (docs/managed-runner-kubernetes-operations.md,
   * "The stop-report finalizer"). A mapping a pass leaves alone — FAILED and not to be retried, or not wanted running
   * (`notDriven`: IDLE or FAILED) — is never driven, so its recorded instance, once deleted, stays held by the
   * stop-report finalizer however long ago its container ended: a runner that failed on 2026-12-14 kept its Pod
   * terminating for nine hours after a node reboot and a deletion. Each such mapping with an instance recorded is read,
   * under its lease, and its instance released when the backend says it is abandoned (`stopReportAbandoned`: deleted,
   * its containers unable to report, past the grace). What is released is recorded first, never invented:
   *
   *   - its host's full report of the stop (`stopConfirmed`) is recorded as the stop proof, as the ordinary pass
   *     records it (`observedStopRecord`), and the runner row marked offline;
   *   - without one, the mapping fences (PREDECESSOR_STOP_UNPROVEN) with the missing report named in its detail: the
   *     next generation waits for an operator's fencing receipt, as for any instance gone without a proof.
   *
   * Then the instance is removed by UID and its finalizer taken off (`removeInstance`). An instance whose runner is
   * still alive is never released here; nor is one of a mapping a pass drives, which records its stop itself. It
   * reads at most once every ABANDONED_SWEEP_INTERVAL_MS, by name (the manager may get Pods, not list them), and
   * answers how many it released.
   */
  async releaseAbandonedStopReports(): Promise<number> {
    if (!this.backend.stopReportAbandoned) return 0;
    const at = this.now().getTime();
    if (this.abandonedSweptAt !== undefined && at - this.abandonedSweptAt < ABANDONED_SWEEP_INTERVAL_MS) return 0;
    this.abandonedSweptAt = at;
    const parked = await this.prisma.managedRunner.findMany({
      where: { ...this.scope, podUid: { not: null }, managementState: { notIn: ['DRAINING', 'SLEEPING'] } },
      orderBy: { updatedAt: 'asc' },
      take: SWEEP_BATCH,
      select: { id: true },
    });
    let released = 0;
    for (const { id } of parked) {
      const leased = await this.acquireLease(id);
      if (!leased) continue;
      try {
        if (await this.releaseAbandoned(leased)) released += 1;
      } catch (error) {
        if (!(error instanceof Superseded)) this.log.warn(`managed runner ${id}: abandoned stop report not released: ${(error as Error).message}`);
      } finally {
        await this.releaseLease(id).catch((error: Error) =>
          this.log.warn(`managed runner ${id}: lease not released (it expires on its own): ${error.message}`),
        );
      }
    }
    return released;
  }

  private async releaseAbandoned(mapping: ManagedRunner): Promise<boolean> {
    if (!mapping.podUid || (await this.drivenWhileDisabled(mapping))) return false;
    const waiting = await this.notDriven(mapping);
    if (waiting !== 'IDLE' && waiting !== 'FAILED') return false;
    const instance = await this.backend.readInstance(mapping);
    if (!instance || instance.uid !== mapping.podUid) return false;
    const now = this.now();
    if (!this.backend.stopReportAbandoned!(instance, now)) return false;
    const predecessor = this.predecessorOf(mapping);
    const held = `${this.backend.terms.instance} ${instance.uid} of generation ${mapping.generation}, deleted and ${instance.phase ?? 'ended'}`;
    if (!stopProofFor(mapping.fencingReceipt, predecessor)) {
      if (instance.stopConfirmed) {
        this.log.warn(`managed runner ${mapping.id}: ${held} in ${mapping.managementState}, which no pass drives; recording ${this.backend.terms.stopReport} and releasing it`);
        const { recorded, interruptSessions } = this.observedStopRecord(mapping, instance);
        mapping = await this.commit(mapping, recorded, { runnerOffline: true, interruptSessions });
      } else {
        const detail = `${held}, ended without ${this.backend.terms.stopReport} of every container: STOP_REPORT_MISSING; released after its grace`;
        this.log.warn(`managed runner ${mapping.id}: ${detail}`);
        await this.fence(mapping, 'PREDECESSOR_STOP_UNPROVEN', detail);
      }
    }
    // Released by UID: a successor under the same name is never removed.
    await this.backend.removeInstance(mapping);
    return true;
  }

  /** One pass over one mapping, under this replica's lease. A mapping not in this manager's scope (another backend's, or another host's) is not driven, nor leased. */
  async reconcile(mappingId: string): Promise<ReconcileOutcome> {
    const leased = await this.acquireLease(mappingId);
    if (!leased) {
      const found = await this.prisma.managedRunner.findUnique({ where: { id: mappingId }, select: { backend: true, clusterKey: true, namespace: true } });
      if (!found) return 'NOT_FOUND';
      return this.owns(found) ? 'LEASED_ELSEWHERE' : 'IDLE';
    }
    try {
      let mapping = leased;
      let verified: VerifiedVolume | undefined;
      for (let steps = 0; steps < MAX_STEPS_PER_PASS; steps += 1) {
        const step = await this.step(mapping, verified);
        if ('done' in step) {
          if (step.done === 'WAITING' && step.transientWait) {
            this.onTransientWait?.(mappingId, step.transientWait, step.cleared);
          }
          return step.done;
        }
        mapping = step.next;
        verified = step.verified;
      }
      return 'WAITING';
    } finally {
      await this.releaseLease(mappingId).catch((error: Error) =>
        this.log.warn(`managed runner ${mappingId}: lease not released (it expires on its own): ${error.message}`),
      );
    }
  }

  private async step(rawMapping: ManagedRunner, verified?: VerifiedVolume): Promise<Step> {
    const mapping = await withCloudMachineTier(this.prisma, rawMapping, this.now());
    if (
      billingEnabled()
      && !billingLimitsEnforced()
      && mapping.desiredState !== 'DELETED'
      && ['REQUESTED', 'WAITING_CAPACITY', 'PROVISIONING', 'STARTING', 'READY'].includes(mapping.managementState)
    ) {
      await syncCloudMachineRecordOnly(
        this.prisma as unknown as PrismaClient,
        mapping.ownerId,
        mapping.runnerId,
        this.backend.computeShare(mapping).cpuMillis,
        this.now(),
      );
    }
    // A disabled or unstarted-plan owner's mapping goes to sleep whatever it wants and whenever it was to be retried.
    // FAILED, deletion and the states nothing drives are left to the rules below.
    const disabled = await this.drivenWhileDisabled(mapping);
    if (!disabled) {
      const waiting = await this.notDriven(mapping);
      if (waiting) return { done: waiting };
    }
    try {
      return await this.drive(mapping, disabled, verified);
    } catch (error) {
      if (error instanceof Superseded) return { done: 'SUPERSEDED' };
      throw error;
    }
  }

  /** Whether `mapping` is driven this pass as a disabled or unstarted-plan owner's: put to sleep, whatever it wants (`whileDisabled`). */
  private async drivenWhileDisabled(mapping: ManagedRunner): Promise<boolean> {
    if (mapping.desiredState === 'DELETED' || !DRIVEN_WHILE_DISABLED.has(mapping.managementState)) return false;
    if (await ownerAccountDisabled(this.prisma, mapping.ownerId)) return true;
    return billingEnabled() && billingLimitsEnforced() && await ownerPlanNotStarted(this.prisma, mapping.ownerId, this.now());
  }

  /** Where a pass leaves a mapping of an owner who is not disabled without driving it, or null when it drives it. */
  private async notDriven(mapping: ManagedRunner): Promise<ReconcileOutcome | null> {
    switch (mapping.managementState) {
      // Whatever is desired: a drain finishes or is called off; a sleeping mapping wakes or stays.
      case 'DRAINING':
      case 'SLEEPING':
        return null;
      // READY is watched under either desire: SLEEPING there is an owner's request to sleep.
      case 'READY':
        return mapping.desiredState === 'DELETED' ? 'IDLE' : null;
      case 'WAITING_CAPACITY':
        if (mapping.desiredState !== 'RUNNING') return 'IDLE';
        return this.capacityDue(mapping, await this.capacityPool()) ? null : 'WAITING_CAPACITY';
      // A failure waits for a retry, or for its slow retry (`crashRetried`); only a missing volume is looked for
      // again meanwhile. A runner a previous version failed for want of a login waits for one now: it is taken up
      // again as a retry would (`loginWaitResumed`).
      case 'FAILED': {
        const code = (mapping.lastError as { code?: unknown } | null)?.code;
        if ((code === MODEL_UNAVAILABLE || code === 'STARTUP_TIMEOUT') && mapping.desiredState === 'RUNNING') return null;
        if (this.slowRetryDue(mapping)) return null;
        if (code !== 'PVC_MISSING') return mapping.desiredState === 'RUNNING' ? 'FAILED' : 'IDLE';
        return null;
      }
      default:
        if (mapping.desiredState !== 'RUNNING') return 'IDLE';
        if (!(ACTIVE_STATES as readonly string[]).includes(mapping.managementState)) return 'IDLE';
        if (mapping.nextAttemptAt && mapping.nextAttemptAt > this.now()) return 'BACKOFF';
        return null;
    }
  }

  private async drive(mapping: ManagedRunner, ownerDisabled = false, verified?: VerifiedVolume): Promise<Step> {
    try {
      if (ownerDisabled) return await this.whileDisabled(mapping);
      switch (mapping.managementState) {
        case 'REQUESTED':
          return await this.requested(mapping);
        case 'WAITING_CAPACITY':
          return await this.admitted(mapping);
        case 'PROVISIONING':
          return await this.provisioning(mapping);
        case 'STARTING':
          return await this.starting(mapping, verified);
        case 'FENCING':
          return (await this.replacePredecessor(mapping)) ?? { done: 'FENCING' };
        case 'DRAINING':
          return await this.draining(mapping);
        case 'SLEEPING':
          return await this.sleeping(mapping);
        case 'FAILED':
          return (await this.loginWaitResumed(mapping)) ?? (await this.startupResumed(mapping)) ?? (await this.crashRetried(mapping))
            ?? ((mapping.lastError as { code?: unknown } | null)?.code === 'PVC_MISSING' ? await this.volumeBack(mapping) : { done: 'FAILED' });
        default:
          return await this.ready(mapping);
      }
    } catch (error) {
      if (error instanceof Superseded) throw error;
      // Each handler below reads the row afresh: the one this step started from may have been
      // advanced by an operation record before the failure.
      const current = await this.reread(mapping.id);
      if (error instanceof ManagedRunnerConflict) {
        this.log.warn(`managed runner ${mapping.id}: ${error.code}: ${error.detail}`);
        return this.fail(current, error.code, error.detail);
      }
      const failure = this.backend.failure(error);
      if (failure?.retryable) {
        if (OBSERVING_STATES.has(current.managementState)) return this.unanswered(current, error);
        return failure.unreachable ? this.unreachable(current, error) : this.backoff(current, error);
      }
      if (failure?.waitForRoom) return this.waitForRoom(current, failure.code, failure.detail);
      if (failure) {
        this.log.warn(`managed runner ${mapping.id}: ${failure.log}`);
        return this.fail(current, failure.code, failure.detail);
      }
      throw error;
    }
  }

  // ── states ─────────────────────────────────────────────────────────────────────────────────

  private async requested(mapping: ManagedRunner): Promise<Step> {
    // An explicit retry with an instance recorded. One still running is waited on again (a retry
    // after a startup timeout); one that stopped is replaced through the single-writer gate.
    if (mapping.podUid) {
      const replaced = await this.replacePredecessor(mapping);
      if (replaced) return replaced;
    }
    // Capacity admission (WAITING_CAPACITY) is decided here, before any resource exists.
    return this.admitted(mapping);
  }

  // ── capacity admission ─────────────────────────────────────────────────────────────────────

  /**
   * The pool as it stands now: the backend's, keyed by its location. Its row is created, or brought
   * to the backend's totals (which a backend may have to ask its host for), on this process's first
   * use; after that only its id is kept, and its figures and revision are read afresh each time —
   * they move with every admission and release, by any replica.
   */
  private async capacityPool(): Promise<CapacityPool> {
    this.pool ??= Promise.resolve()
      .then(() => this.backend.capacityBudget())
      .then((budget) => syncCapacityPool(this.prisma, this.backend.location, budget))
      .then((pool) => pool.id)
      .catch((error: Error) => {
        this.pool = undefined;
        throw error;
      });
    const pool = await readCapacityPool(this.prisma, await this.pool);
    if (!pool) {
      this.pool = undefined;
      throw new Error('the capacity pool row is gone');
    }
    return pool;
  }

  /** A waiting intent looks again at its retry time, or as soon as the pool moved since it was refused. */
  private capacityDue(mapping: ManagedRunner, pool: CapacityPool): boolean {
    if (!mapping.nextAttemptAt || mapping.nextAttemptAt <= this.now()) return true;
    return mapping.capacityRevision === null || mapping.capacityRevision < pool.revision;
  }

  /**
   * Admit the mapping to the environment's budget and move it on to PROVISIONING — or record why it
   * waits. What it already holds is not taken again: a mapping waking from sleep holds its storage
   * and asks for compute alone; one whose generation advanced on a retry holds both. The share and
   * the pool's figures change in one transaction, the pool's by a single conditional UPDATE that
   * takes nothing unless every dimension still fits (managed-runner-capacity.ts).
   *
   * A new storage share is the volume of the mapping's size (`storageShare(mapping)`); one held is kept, whatever the
   * size now: a resize that grows the volume raised it already, in the transaction that recorded the size
   * (managed-runner-capacity.ts `growStorageShare`), and a smaller size never shrinks it.
   *
   * A compute share records the size it was taken for (managed-runner-size.ts). One held for another size than the
   * mapping's now — a retry that kept it after the size changed, or a size changed between admission and the instance
   * being made (`starting` sends that one back here) — is given back and taken again at the size the instance will be
   * built at, in the same transaction, so the pool counts the new size alone, never the old one or both.
   */
  private async admitted(mapping: ManagedRunner): Promise<Step> {
    const now = this.now();
    const pool = await this.capacityPool();
    const held = readReservation(mapping.reservation);
    const resized = held?.compute ? this.resizeTo(mapping) : null;
    const targetStorage = this.backend.storageShare(mapping);
    const extraStorage = held?.storage && targetStorage.durableBytes > held.storage.durableBytes
      ? { durableBytes: targetStorage.durableBytes - held.storage.durableBytes }
      : null;
    const needStorage = held?.storage ? extraStorage : targetStorage;
    const needCompute = held?.compute && !resized ? null : this.backend.computeShare(mapping);
    const size = this.builtSize(mapping);
    const reservation: ManagedRunnerReservation = {
      version: 1,
      pool: held?.pool ?? pool.id,
      storage: !held?.storage
        ? { ...targetStorage, reservedAt: now.toISOString() }
        : extraStorage
          ? { ...held.storage, durableBytes: targetStorage.durableBytes, grownAt: now.toISOString() }
          : held.storage,
      compute: needCompute
        ? { ...needCompute, reservedAt: now.toISOString(), generation: mapping.generation, ...(size ? { size } : {}) }
        : held!.compute,
    };
    const onward: Prisma.ManagedRunnerUpdateManyMutationInput = {
      managementState: 'PROVISIONING',
      stateEnteredAt: now,
      startupDeadlineAt: new Date(now.getTime() + this.profile.lifecycle.startupDeadlineSeconds * 1000),
      nextAttemptAt: null,
      capacityRevision: null,
      lastError: this.restartReason(mapping),
    };
    if (!needStorage && !needCompute) return { next: await this.commit(mapping, onward) };
    const taken = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const { count } = await tx.managedRunner.updateMany({
          where: { id: mapping.id, revision: mapping.revision, leaseHolder: this.holder },
          data: { ...onward, reservation: reservation as unknown as Prisma.InputJsonValue, revision: { increment: 1 }, leaseExpiresAt: this.leaseUntil(now) },
        });
        if (count === 0) throw new Superseded();
        // The share taken for the old size goes back first, so the new one is measured against the pool without it.
        if (resized) await releaseCapacity(tx, held!.pool, computeOf(held), null);
        // Refused, the transaction is rolled back whole: the mapping is not moved either, and keeps what it held.
        if (!(await reserveCapacity(tx, reservation.pool, needCompute, needStorage))) throw new CapacityRefused();
        return true;
      },
      loggedRetry(this.log, 'managedRunners.admit'),
    ).catch((error: unknown) => {
      if (error instanceof CapacityRefused) return false;
      throw error;
    });
    if (taken) {
      if (resized) this.log.warn(`managed runner ${mapping.id}: its compute was held for another size; taken again at ${sizeText(resized)}`);
      return { next: await this.reread(mapping.id) };
    }
    // The revision read before the attempt: a release that lands after it moves the pool past it, and
    // the intent looks again at once rather than at its retry time.
    return this.waitForCapacity(mapping, reservation.pool, pool.revision, needCompute, needStorage);
  }

  /** No room: WAITING_CAPACITY with what is short, a retry time and the pool revision it was refused at. */
  private async waitForCapacity(
    mapping: ManagedRunner,
    poolId: string,
    refusedAt: number,
    compute: ComputeAmounts | null,
    storage: StorageAmounts | null,
  ): Promise<Step> {
    const now = this.now();
    const pool = await readCapacityPool(this.prisma, poolId);
    const short = pool ? shortDimensions(pool, compute, storage) : [];
    // A runner with a size of its own is told that size, and whether it can ever fit this environment at it.
    const size = this.builtSize(mapping);
    const tooLarge = !!pool && exceedsBudget(pool, compute);
    const detail = (short.length ? `short of ${short.join(', ')}` : 'the pool moved while admitting') + (tooLarge ? '; its size exceeds the whole budget' : '');
    const entering = mapping.managementState !== 'WAITING_CAPACITY';
    if (entering) this.log.warn(`managed runner ${mapping.id}: WAITING_CAPACITY: ${detail}`);
    await this.commit(mapping, {
      managementState: 'WAITING_CAPACITY',
      // The wait is measured, and served, from when it began.
      ...(entering ? { stateEnteredAt: now } : {}),
      lastError: {
        code: MANAGED_RUNNER_CAPACITY_UNAVAILABLE,
        message: capacityShortMessage(short, size ? sizeText(size) : undefined, tooLarge),
        retryable: true,
        detail,
        short,
      },
      nextAttemptAt: new Date(now.getTime() + this.profile.lifecycle.capacityRetrySeconds * 1000),
      capacityRevision: refusedAt,
    });
    return { done: 'WAITING_CAPACITY' };
  }

  /**
   * The data volume, then the generation's credentials, then the volume's storage, then STARTING. The volume and both
   * credentials are read side by side, and the credentials are made as soon as the volume exists rather than once it is
   * bound: they need nothing of it, so a claim still binding (a provisioner's RBD create, the PV controller's bind of a
   * pool volume) is waited for with them in place, and the PVC-Bound re-kick goes straight on to the Pod. Once the
   * volume is bound and its storage checked and recorded, the same step enters STARTING, handing `starting` what it
   * read (`Step.verified`).
   */
  private async provisioning(start: ManagedRunner): Promise<Step> {
    const drive = this.backend.driveMount;
    const [{ mapping, volume }, credential, mount] = await settledInOrder([
      this.ensureVolume(start),
      start.pvcUid ? this.backend.readCredential(start) : Promise.resolve(null),
      start.pvcUid && drive ? drive.read(start) : Promise.resolve(null),
    ]);
    if (!mapping.pvcUid) return { next: await this.commit(mapping, { pvcUid: volume.uid, ...this.settled(mapping), ...this.roomMade(mapping) }) };

    const prepared = await this.credentialsInPlace(mapping, credential, mount);
    if ('step' in prepared) return prepared.step;
    let current = prepared.mapping;
    // Pending when read, and something was made since: the claim may have bound meanwhile, and is read once more.
    const bound = volume.boundTo || !prepared.made ? volume : await this.readVolumeAgain(current);
    if (!bound.boundTo) return this.volumeWait(current, 'PVC_UNBOUND');

    const backing = await this.backend.readBacking(bound);
    if (!backing) return this.volumeWait(current, 'PV_UNREADABLE');
    const backingProblem = this.backend.backingProblem(backing, current);
    if (backingProblem) throw new ManagedRunnerConflict('PV_CONFLICT', backingProblem);
    if (!current.pvUid || !current.volumeHandle) current = await this.recordBacking(current, backing);
    return {
      next: await this.commit(current, {
        managementState: 'STARTING',
        stateEnteredAt: this.now(),
        lastError: this.restartReason(current),
        ...this.settled(current),
        ...this.roomMade(current),
      }),
      verified: { volume: bound, backing },
    };
  }

  /**
   * The generation's bootstrap credential, its hash adopted by the runner row, and the drive's mount credential
   * delivered, from the reads `provisioning` made (`found`, `mount`). A retired generation's bootstrap credential is
   * removed first (`replaceRetiredCredential`). The two are independent and made side by side: the mount credential's
   * delivery writes no mapping row, so it never races the bootstrap credential's commits on the revision. `made` says
   * whether anything was created here.
   */
  private async credentialsInPlace(
    mapping: ManagedRunner,
    found: ManagedCredential | null,
    mount: ManagedCredential | null,
  ): Promise<{ step: Step } | { mapping: ManagedRunner; made: boolean }> {
    const retired = await this.replaceRetiredCredential(mapping, found);
    if (retired) return { step: retired };
    const [issued, delivered] = await settledInOrder([this.bootstrapCredential(mapping, found), this.driveMountInPlace(mapping, mount)]);
    if (delivered === 'PENDING') return { step: await this.waitWithin(issued.mapping, 'DRIVE_MOUNT_PENDING') };
    return { mapping: issued.mapping, made: issued.issued || delivered === 'DELIVERED' };
  }

  /** The bootstrap credential (`ensureCredential`) and, before any instance exists, the runner row's adoption of it. */
  private async bootstrapCredential(mapping: ManagedRunner, found: ManagedCredential | null): Promise<{ mapping: ManagedRunner; issued: boolean }> {
    const ensured = await this.ensureCredential(mapping, found);
    if (ensured.mapping.podUid) return ensured;
    return { mapping: (await this.adoptCredential(ensured.mapping, ensured.credential)) ?? ensured.mapping, issued: ensured.issued };
  }

  /** The mapping's recorded volume read again, held to the same identity as `ensureVolume` holds it. */
  private async readVolumeAgain(mapping: ManagedRunner): Promise<ManagedVolume> {
    const volume = await this.backend.readVolume(mapping);
    if (!volume) throw new ManagedRunnerConflict('PVC_MISSING', `${this.backend.terms.volume} ${mapping.pvcName} (${mapping.pvcUid}) is gone`);
    const problem = this.backend.volumeProblem(volume, mapping);
    if (problem) throw new ManagedRunnerConflict('PVC_CONFLICT', problem);
    return volume;
  }

  /**
   * The instance of the generation: created once nothing holds the volume and the guard is proved in force, then
   * watched until READY. `verified` is the volume and storage the step before, in the same pass, read and checked
   * (`provisioning`); otherwise they are read and checked here (`verifyStorage`). With no instance recorded, one is
   * about to be made, so what its create needs — the volume's holders, the processes' image agreement, the image
   * channel — is read beside the instance rather than after it; each is still decided on in the order below, and all
   * of them before anything is created.
   */
  private async starting(start: ManagedRunner, verified?: VerifiedVolume): Promise<Step> {
    const creating = !start.podUid;
    const storageRead = verified ? this.recordVolumeMeasurement(start, verified.volume).then(() => verified) : this.verifyStorage(start);
    const [storage, found, holders, skewed, channel] = await settledInOrder([
      storageRead,
      this.backend.readInstance(start),
      creating ? storageRead.then((read) => this.backend.volumeHolders(read)) : Promise.resolve([]),
      creating ? this.skewedPeers() : Promise.resolve(null),
      creating ? this.imageChannel(start) : Promise.resolve(null),
    ]);
    let mapping = start;
    let instance = found;
    if (!instance && mapping.podUid) {
      // The recorded instance is gone, and nothing proves it stopped writing.
      return this.fence(mapping, 'PREDECESSOR_STOP_UNPROVEN', this.goneUnproven(mapping));
    }
    if (!instance) {
      // A size set since its compute was taken: back through admission (`admitted`), which takes it again at the size
      // this instance would be built at, before anything is made.
      if (this.resizeTo(mapping)) {
        return { next: await this.commit(mapping, { managementState: 'REQUESTED', stateEnteredAt: this.now(), startupDeadlineAt: null }) };
      }
      // The one instance of this generation, created only on a volume nothing else holds (a backup's
      // helper container, an attachment left behind), and only where the backend's single-instance
      // guard is known to refuse any other.
      if (holders.length > 0) return this.volumeInUse(mapping, holders.join(', '));
      // Read afresh before every create; a read that fails throws, and nothing is written or created.
      if (skewed) return this.imageSkew(mapping, skewed);
      const waited = (mapping.lastError as { code?: unknown } | null)?.code;
      if (waited === 'VOLUME_IN_USE' || waited === 'RUNNER_IMAGE_SKEW') {
        // Free again, or the processes agree: the startup deadline runs from now, and a restart's own reason is back.
        mapping = await this.commit(mapping, {
          lastError: this.restartReason(mapping),
          startupDeadlineAt: new Date(this.now().getTime() + this.profile.lifecycle.startupDeadlineSeconds * 1000),
        });
      }
      // Resized to more cores: its volume grows before the instance mounts it.
      const growing = await this.volumeGrown(mapping, storage);
      if (growing) return growing;
      // An account without Beta updates has its Pods made from the stable release's image, where one is pinned.
      await this.backend.requireInstanceGuard(mapping, channel!);
      const begun = await this.beginOperation(mapping, 'CREATE_POD');
      try {
        instance = await this.backend.createInstance(begun, channel!);
      } catch (error) {
        // Refused for a holder that came after the look above, with nothing made: the same wait.
        if (error instanceof ManagedVolumeHeld) return this.volumeInUse(begun, error.detail, { resourceOperationState: 'COMPLETED' });
        if (error instanceof ManagedInstanceLimit) return this.waitForRoom(begun, 'CONTAINER_LIMIT', error.detail);
        if (error instanceof ManagedFirewallNotEnforced) {
          return this.waitForRoom(begun, 'FIREWALL_NOT_ENFORCED', error.detail, 'once the firewall is in force');
        }
        throw error;
      }
      return { next: await this.recordInstance(begun, instance, this.roomMade(begun)) };
    }
    if (mapping.podUid && instance.uid !== mapping.podUid) {
      return this.fence(mapping, 'POD_REPLACED', this.replacedUnproven(mapping, instance));
    }
    this.checkInstance(mapping, instance);
    if (instance.uid !== mapping.podUid || instance.node !== mapping.nodeName) {
      return { next: await this.recordInstance(mapping, instance) };
    }
    if (instance.terminated) return this.terminated(mapping, instance);
    // A released instance still being removed: wait for it to go, then the gate decides.
    if (instance.removing) return this.waitWithin(mapping, 'INSTANCE_REMOVING', instance.omittedVolumeInit === true);
    const unschedulable = instance.unschedulable ?? null;
    if (unschedulable && this.now().getTime() - unschedulable.since.getTime() >= SANDBOX_UNSCHEDULABLE_AFTER_MS) {
      return this.whileUnschedulable(mapping, instance, unschedulable);
    }
    // Placed after a wait for room: the wait's reason goes, and the startup deadline runs from now.
    if ((mapping.lastError as { code?: unknown } | null)?.code === MANAGED_RUNNER_UNSCHEDULABLE && !unschedulable) {
      this.log.warn(`managed runner ${mapping.id}: its ${this.backend.terms.instance} ${instance.uid} was placed after waiting for room`);
      mapping = await this.commit(mapping, this.roomMade(mapping));
    }
    if (instance.mounting) return this.whileMounting(mapping, instance, storage.backing);
    // Mounted after all: that wait's reason goes, and the startup deadline runs from now.
    if ((mapping.lastError as { code?: unknown } | null)?.code === 'VOLUME_NOT_MOUNTED') {
      mapping = await this.commit(mapping, {
        lastError: this.restartReason(mapping),
        startupDeadlineAt: new Date(this.now().getTime() + this.profile.lifecycle.startupDeadlineSeconds * 1000),
      });
    }
    if (!instance.running && instance.preparing) return this.whilePreparing(mapping, instance);
    const report = instance.running ? await this.reportSince(mapping, mapping.stateEnteredAt) : null;
    if (!report) return this.waitWithin(mapping, instance.running ? 'AWAITING_HEARTBEAT' : 'AWAITING_RUNNING', instance.omittedVolumeInit === true);
    // READY needs model supply as well as a live instance: a runtime signed in on the runner, or else
    // one of the owner's own model keys a runtime it has installed runs. What it is found ready with —
    // the runtime's name, or the key's slug — is what a first session on this runner starts on,
    // recorded, never guessed later. Last, and only while its Cloud switch is on, the free-model trial on
    // OpenCode: recorded as MANAGED_TRIAL_SUPPLY, supply for a free-trial session alone.
    const [runtime] = managedRuntimeSupply(report);
    const initialProvider = runtime
      ?? (await managedKeySupply(this.prisma, mapping.ownerId, report))
      ?? managedTrialSupply(report);
    if (!initialProvider) return this.withoutSupply(mapping);
    // The attempts it took stay counted until it has stayed up (`stoodUp`): a crash loop that
    // reaches READY each time still ends.
    const now = this.now();
    await this.commit(mapping, {
      managementState: 'READY',
      stateEnteredAt: now,
      nextAttemptAt: null,
      startupDeadlineAt: null,
      lastError: Prisma.DbNull,
      initialProvider,
      ...(mapping.volumeInitializedAt === null ? { volumeInitializedAt: now } : {}),
      // The next generation READY ends the owner's Update Now.
      ...(ownerUpdatePending(mapping) ? { updateCompletedAt: now } : {}),
    });
    return { done: 'READY' };
  }

  private async ready(mapping: ManagedRunner): Promise<Step> {
    await this.verifyStorage(mapping);
    const channel = await this.imageChannel(mapping);
    const instance = await this.backend.readInstance(mapping, channel);
    if (!instance) {
      return this.fence(mapping, 'PREDECESSOR_STOP_UNPROVEN', this.goneUnproven(mapping));
    }
    if (instance.uid !== mapping.podUid) {
      return this.fence(mapping, 'POD_REPLACED', this.replacedUnproven(mapping, instance));
    }
    this.checkInstance(mapping, instance);
    if (instance.terminated) return this.terminated(mapping, instance);
    if (instance.running && mapping.concurrencyCap !== null && this.stoodUp(mapping)) {
      mapping = await this.commit(mapping, { concurrencyCap: null });
    }
    await this.recordImageOutdated(mapping, instance);
    // A stale heartbeat makes READY unusable (the status says so); it is not proof the instance died,
    // and on its own it authorizes nothing. Of a previous image, on a link-only server, it is asked to stop.
    return (await this.stopSilentPrevious(mapping, instance))
      ?? (await this.rollAllowedImage(mapping, instance, channel))
      ?? (await this.resizeWhenIdle(mapping, instance, channel))
      ?? (await this.beginDrain(mapping))
      ?? { done: 'READY' };
  }

  private async rollAllowedImage(mapping: ManagedRunner, instance: ManagedInstance, channel: ManagedImageChannel): Promise<Step | null> {
    // A1 holds voluntary image rolls onto a beta only. Wakes, crash restarts and new Pods still use the channel's image:
    // runner.image, a beta, until a stable release is pinned for the `stable` channel.
    if (instance.previousImage && await heldBetaVersion(this.prisma, mapping.ownerId, instance.currentImageVersion)) return null;
    const image = channel === 'stable' ? (this.backend.stableImage ?? this.backend.rollImage) : this.backend.rollImage;
    return (await this.ownerUpdate(mapping, instance, image)) ?? this.rollPreviousImage(mapping, instance, image);
  }

  /**
   * A READY runner running at another size than its own (`resizeTo`: an administrator set, changed or cleared its size
   * since its instance was built) is recreated at the new one by the image roll's drain (`rollWhenIdle`): once it is
   * idle — by its own fresh report and by the records, without waiting out the idle interval — it drains as for sleep,
   * marked as a roll to the image its instances are made from now, and once its instance has accepted and exited it
   * wakes at once as the next generation on the same volume and runner, its compute taken again and its instance built
   * at the new size (`fallAsleep`, `admitted`). Nothing in flight is cut short: while it has work it stays READY at the
   * old size, and the owner's status says it restarts once that work is done (managed-runner-status.ts `resize`);
   * demand before the instance accepts calls the drain off, as it calls off an automatic roll, and the next idle pass
   * tries again. While that image is not known (Docker before its first reading), it waits. Null when it stays.
   */
  private async resizeWhenIdle(mapping: ManagedRunner, instance: ManagedInstance, channel: ManagedImageChannel): Promise<Step | null> {
    if (!instance.running || mapping.desiredState !== 'RUNNING') return null;
    const size = this.resizeTo(mapping);
    if (!size) return null;
    const image = channel === 'stable' ? (this.backend.stableImage ?? this.backend.rollImage) : this.backend.rollImage;
    if (!image) return null;
    return this.rollWhenIdle(mapping, image, `idle at a size it no longer has, to be ${sizeText(size)}`);
  }

  /**
   * Before an instance is made: the volume as large as the mapping's storage share says (a resize to more cores raised
   * the share, managed-runner-capacity.ts `growStorageShare`), by the backend (`growVolume`). Null when it is, and the
   * instance is made; a wait (within the startup deadline) while the growth is asked for or under way, so no instance
   * mounts the volume before it has grown. A growth the backend's host refuses is logged, and the instance starts on the
   * volume as it is, the share kept: the next instance made asks again. Never shrinks.
   */
  private async volumeGrown(mapping: ManagedRunner, verified: VerifiedVolume): Promise<Step | null> {
    const bytes = readReservation(mapping.reservation)?.storage?.durableBytes;
    if (bytes === undefined || !this.backend.growVolume) return null;
    const growth = await this.backend.growVolume(mapping, verified, bytes);
    if (growth.state === 'ready') return null;
    const sizes = `from ${storageText(growth.from)} to ${storageText(growth.to)}`;
    if (growth.state === 'refused') {
      this.log.warn(`managed runner ${mapping.id}: its ${this.backend.terms.volume} ${mapping.pvcName} was not grown ${sizes}: ${growth.detail}; it starts at the size it has`);
      return null;
    }
    if (growth.asked) this.log.warn(`managed runner ${mapping.id}: its ${this.backend.terms.volume} ${mapping.pvcName} asked to grow ${sizes} before its instance starts`);
    return this.waitWithin(mapping);
  }

  /** The size the mapping's running instance is to be recreated at (managed-runner-size.ts `pendingResize`), or null. */
  private resizeTo(mapping: ManagedRunner): ManagedRunnerSizeAmounts | null {
    const standard = this.backend.standardSize?.();
    if (!standard) return null;
    const held = readReservation(mapping.reservation)?.compute;
    if (held && (held.vmShape ?? !!held.kvmSlots) !== !!this.backend.computeShare(mapping).kvmSlots) return this.builtSize(mapping) ?? standard;
    return pendingResize(standard, mapping);
  }

  /** The size the mapping's next instance is built at, as its compute share records it: its own, or null for the profile's. */
  private builtSize(mapping: ManagedRunner): ManagedRunnerSizeAmounts | null {
    const standard = this.backend.standardSize?.();
    return standard ? ownSize(standard, mapping) : null;
  }

  /**
   * Which pinned image this owner's instances are made from and measured against (docs/runner-beta-updates-design.md
   * §3): `stable`, the newest stable release's, for an account without Beta updates where the backend pins one
   * (`stableImage`), and `latest` otherwise. Decision B1: such an account's runner that last reported a beta newer than
   * that stable release (`runsNewerBeta`) stays on `latest`, so it is never moved back, by a roll, an update or its
   * next Pod; once a stable release overtakes the beta, its next idle roll moves it onto the stable image. Read afresh
   * on every pass that creates or judges an instance, so that the setting, turned on or off, moves the runner at its
   * next idle roll; nothing is read where no stable image is pinned.
   */
  private async imageChannel(mapping: ManagedRunner): Promise<ManagedImageChannel> {
    if (!this.backend.stableImage) return 'latest';
    if (await acceptsBetaUpdates(this.prisma, mapping.ownerId)) return 'latest';
    const runner = await this.prisma.runner.findUnique({ where: { id: mapping.runnerId }, select: { version: true } });
    return runsNewerBeta(runner?.version, this.backend.stableImageVersion) ? 'latest' : 'stable';
  }

  /**
   * What the owner's status says of the image (`update`): a READY instance made from a previous image, with the
   * source commit the image it would be made from now was built from, is recorded as outdated since this pass first
   * found it so (`imageOutdatedSince`, `currentImageSha`, with the release that image was published for as
   * `currentImageVersion` where the backend names one); anything else — current, or a backend that cannot name the
   * current build — clears them. Written only when that changes, under this replica's lease, as a predicate
   * write of its own columns that leaves `revision` alone: the status reads it, nothing decides on it.
   */
  private async recordImageOutdated(mapping: ManagedRunner, instance: ManagedInstance): Promise<void> {
    const sha = instance.previousImage ? (instance.currentImageRevision ?? null) : null;
    const version = !instance.previousImage ? null : (instance.currentImageVersion ?? null);
    if (sha === mapping.currentImageSha && version === mapping.currentImageVersion && (sha === null) === (mapping.imageOutdatedSince === null)) return;
    await this.prisma.managedRunner.updateMany({
      where: { id: mapping.id, leaseHolder: this.holder },
      data: {
        currentImageSha: sha,
        currentImageVersion: version,
        imageOutdatedSince: sha === null ? null : (mapping.imageOutdatedSince ?? this.now()),
      },
    });
  }

  /**
   * A READY instance made from a previous image (`previousImage`) on a backend that moves such instances onto the
   * image it makes them from now (`image`: the backend's `rollImage`, Kubernetes and Docker, or its `stableImage` for an
   * account without Beta updates): once it is idle — by its own fresh report and by the
   * records, as for sleep, but without waiting out the idle interval — it drains exactly as for sleep, marked as a
   * roll (`imageRollTo`). Demand calls the roll off like any drain, and the next idle pass tries again. Once the
   * instance has stopped and the mapping falls asleep, the mark wakes it at once: the next generation is made from
   * the current image, on the same volume and runner. Nothing in flight is cut short. Null when it stays.
   */
  private async rollPreviousImage(mapping: ManagedRunner, instance: ManagedInstance, image: string | undefined): Promise<Step | null> {
    if (!image || !instance.previousImage || !instance.running || mapping.desiredState !== 'RUNNING') return null;
    return this.rollWhenIdle(mapping, image, `idle on a previous image (${instance.previousImage})`);
  }

  /**
   * The owner's Update Now (ManagedRunnerService.updateNow), in progress on a READY instance. While the live processes
   * pin different images (`skewedPeers`), "current" is not settled: null, and the request stays pending. An instance
   * found already on the current image ends the request (`updateCompletedAt`). Otherwise, null when it stays:
   *
   *   - Asked of a busy runner with the owner's word that its turns may be interrupted (`updateInterruptTurns`), on a
   *     backend whose host reports every stop it makes (`stopInstance`, Docker and Kubernetes): the instance is asked
   *     to stop (`stopForOwnerUpdate`), and its host's report of the exit is read as for any stop (`terminated`).
   *   - Otherwise — an idle runner's request, or a busy one's on a backend that cannot stop it — the same
   *     roll as `rollPreviousImage`, on any backend: once the instance is idle, by its own fresh report and by the
   *     records, it drains marked as a roll and wakes at once as the next generation, made from the image the backend
   *     makes this owner's instances from now, on the same volume and runner. Nothing in flight is cut short: while busy
   *     it stays READY and the next pass asks again. The mark names that image (`rollImage`), or where the backend has
   *     none the current build's commit. Demand does not call that drain off (`drainAbort`).
   */
  private async ownerUpdate(mapping: ManagedRunner, instance: ManagedInstance, rollImage: string | undefined): Promise<Step | null> {
    if (!ownerUpdatePending(mapping)) return null;
    if (await this.skewedPeers()) return null;
    if (!instance.previousImage) {
      // A predicate write of its own column under this replica's lease, as recordImageOutdated's: nothing decides on it.
      await this.prisma.managedRunner.updateMany({
        where: { id: mapping.id, leaseHolder: this.holder, updateRequestedAt: mapping.updateRequestedAt },
        data: { updateCompletedAt: this.now() },
      });
      return null;
    }
    if (!instance.running || mapping.desiredState !== 'RUNNING') return null;
    if (mapping.updateInterruptTurns && this.backend.stopInstance) return this.stopForOwnerUpdate(mapping, instance);
    const image = rollImage ?? mapping.currentImageSha ?? instance.currentImageRevision ?? instance.previousImage;
    return this.rollWhenIdle(
      mapping,
      image,
      `its owner asked to update it (${mapping.updateRequestedAt!.toISOString()}), idle on a previous image (${instance.previousImage})`,
    );
  }

  /**
   * The owner's Update Now of a busy runner, with their word that its turns may be interrupted, on a backend whose host
   * reports every stop it makes: the READY instance is asked to stop (`stopInstance`), as `stopSilentPrevious` asks.
   * Docker sends SIGTERM with the profile's stop grace, and Kubernetes deletes the Pod with its termination grace, which
   * the kubelet turns into the same SIGTERM; the runner's ordinary shutdown stops its turns, which stay resumable; that
   * works on every runner image. Asking is no proof: the mapping stays READY, nothing is created, and
   * every pass asks again until its host reports the exit. That report is the stop proof (`terminated`): recorded, the
   * container removed by UID, its volume released, and only then the next generation made from the image the backend
   * makes instances from now, on the same volume and runner. Demand changes none of it.
   *
   * The first ask of this request is recorded before it is sent (`stopRequestedAt`, its acknowledgement cleared), and the
   * host's report of the exit that follows it is recorded as its acknowledgement (`stopAcknowledgedAt`, in
   * `terminated`), so a rollout can read on the mapping that the owner's stop, and nothing else, restarted the instance.
   * Both stay on the next generation until another stop is asked of it.
   */
  private async stopForOwnerUpdate(mapping: ManagedRunner, instance: ManagedInstance): Promise<Step> {
    if (!mapping.stopRequestedAt || mapping.stopRequestedAt.getTime() < mapping.updateRequestedAt!.getTime()) {
      mapping = await this.commit(mapping, { stopRequestedAt: this.now(), stopAcknowledgedAt: null });
    }
    this.log.warn(
      `managed runner ${mapping.id}: its owner asked to update it now (${mapping.updateRequestedAt!.toISOString()}), interrupting its turns; `
        + `asking its ${this.backend.terms.instance} ${instance.uid} of generation ${mapping.generation}, made from a previous image `
        + `(${instance.previousImage}), to stop`,
    );
    await this.backend.stopInstance!(mapping);
    return { done: 'READY' };
  }

  /**
   * The roll's drain, for `rollPreviousImage` and `ownerUpdate`: once the instance is idle — by its own fresh report
   * and by the records, as for sleep, but without waiting out the idle interval — it drains exactly as for sleep,
   * marked `imageRollTo`. Null while it is not idle, or while the live processes pin different images (`skewedPeers`,
   * read last, just before the write).
   */
  private async rollWhenIdle(mapping: ManagedRunner, image: string, why: string): Promise<Step | null> {
    const now = this.now();
    const report = await this.instanceReport(mapping, now);
    if (!report || !workloadIdle(report) || report.draining) return null;
    if ((await managedRunnerWork(this.prisma, mapping.runnerId, now)).length > 0) return null;
    if (await this.skewedPeers()) return null;
    const { count } = await this.prisma.managedRunner.updateMany({
      where: {
        id: mapping.id,
        revision: mapping.revision,
        leaseHolder: this.holder,
        managementState: 'READY',
        desiredState: 'RUNNING',
        demandRevision: mapping.demandRevision,
      },
      data: {
        managementState: 'DRAINING',
        desiredState: 'SLEEPING',
        imageRollTo: image,
        stateEnteredAt: now,
        drainDemandRevision: mapping.demandRevision,
        stopRequestedAt: now,
        stopAcknowledgedAt: null,
        lastError: Prisma.DbNull,
        revision: { increment: 1 },
        leaseExpiresAt: this.leaseUntil(now),
      },
    });
    if (count === 0) throw new Superseded();
    this.log.warn(`managed runner ${mapping.id}: ${why}; draining generation ${mapping.generation} to wake it on ${image}`);
    return { next: await this.reread(mapping.id) };
  }

  /**
   * A READY instance made from a previous image (`previousImage`, which an upgrade leaves every running one on),
   * silent past PREVIOUS_IMAGE_SILENCE_MS — or past the profile's freshness, if that is longer — on a server that
   * takes the daemon's calls over the runner link alone: a runner from before the link client, which that server
   * answers 426 on every call. It never beats again, so it can neither be used nor put to sleep. It is asked to stop,
   * where its host reports every stop it makes (`stopInstance`, Docker); asking is no proof. Its host's report of the
   * exit is, read as for any stop (`terminated`): recorded as the proof, the container removed by UID, its volume
   * released, and the next generation made from the image the profile names now, on the same volume and runner (or
   * asleep, if its owner asked). A stop reported by anything else, or a container gone, fences. Null when it stays.
   * Never on Kubernetes (`stopsUnasked`), where only the owner's Update Now stops an instance.
   */
  private async stopSilentPrevious(mapping: ManagedRunner, instance: ManagedInstance): Promise<Step | null> {
    if (!this.stopsUnasked || !instance.previousImage || !instance.running) return null;
    if (!(await this.linkOnly())) return null;
    const now = this.now();
    const beats = await this.prisma.runner.findUnique({ where: { id: mapping.runnerId }, select: RUNNER_BEATS });
    const beat = runnerLastBeatAt(beats);
    const silenceMs = Math.max(PREVIOUS_IMAGE_SILENCE_MS, this.profile.lifecycle.heartbeatFreshSeconds * 1000);
    if (beat && now.getTime() - beat.getTime() <= silenceMs) return null;
    this.log.warn(
      `managed runner ${mapping.id}: READY, its ${this.backend.terms.instance} ${instance.uid} of generation ${mapping.generation} made from a `
        + `previous image (${instance.previousImage}) and silent since ${beat?.toISOString() ?? 'it started'}, on a server that takes runners `
        + `over the link alone; asking it to stop, so that the next generation starts from the current image`,
    );
    await this.backend.stopInstance!(mapping);
    return { done: 'READY' };
  }

  // ── sleep and wake ─────────────────────────────────────────────────────────────────────────

  /**
   * What the authorized instance last reported, if it may be believed: it declares it can sleep, it
   * heartbeated recently, and the report is fresh and comes from the generation and instance recorded
   * now. Null otherwise — missing or stale telemetry never lets anything sleep.
   */
  private async instanceReport(mapping: ManagedRunner, now: Date): Promise<StoredManagedWorkload | null> {
    const runner = await this.prisma.runner.findUnique({
      where: { id: mapping.runnerId },
      select: { capabilities: true, ...RUNNER_BEATS, managedWorkload: true },
    });
    return freshInstanceReport(runner, runnerLastBeatAt(runner), mapping, now, this.profile.lifecycle.heartbeatFreshSeconds * 1000);
  }

  /**
   * READY, and asked to sleep — by the owner, or by the idle interval having passed since the
   * runner became READY, since the last demand and by the instance's own count — with nothing in the
   * records and nothing in flight on the instance: drain. The owner's request is answered only by a
   * report the instance sent after it (`sleepRequestedAt`): one from before may predate a write or a
   * turn begun since, and draining on it would stop claims on a busy runner. Claims stop at once (the claim refuses a
   * draining mapping), and the instance's heartbeats carry the sleep request from now on. The
   * compare-and-set includes the demand revision this decision read, so demand that came meanwhile
   * keeps the runner READY.
   */
  private async beginDrain(mapping: ManagedRunner): Promise<Step | null> {
    const now = this.now();
    // STARTING only while it waits for a login (`withoutSupply`): that reason stays on it through the
    // drain and the sleep, so a client still points at the sign-in, and a drain called off goes back to it.
    const waitingForLogin = mapping.managementState === 'STARTING';
    const asked = mapping.desiredState === 'SLEEPING';
    const idleMs = this.profile.lifecycle.idleSeconds * 1000;
    const quietSince = Math.max(mapping.stateEnteredAt.getTime(), mapping.lastDemandAt?.getTime() ?? 0);
    if (!asked && now.getTime() - quietSince < idleMs) return null;
    const report = await this.instanceReport(mapping, now);
    // The runner's own upkeep (a dedupe pass) holds off only the idle interval's sleep: asked, the instance stops it.
    if (!report || !(asked ? noUserWork(report) : workloadIdle(report)) || report.draining) return null;
    if (asked && mapping.sleepRequestedAt && Date.parse(report.receivedAt) <= mapping.sleepRequestedAt.getTime()) return null;
    if (!asked && Date.parse(report.receivedAt) - report.idleSeconds * 1000 > now.getTime() - idleMs) return null;
    if ((await managedRunnerWork(this.prisma, mapping.runnerId, now)).length > 0) return null;
    const { count } = await this.prisma.managedRunner.updateMany({
      where: {
        id: mapping.id,
        revision: mapping.revision,
        leaseHolder: this.holder,
        managementState: mapping.managementState,
        desiredState: mapping.desiredState,
        demandRevision: mapping.demandRevision,
      },
      data: {
        managementState: 'DRAINING',
        imageRollTo: null,
        desiredState: 'SLEEPING',
        stateEnteredAt: now,
        drainDemandRevision: mapping.demandRevision,
        stopRequestedAt: now,
        stopAcknowledgedAt: null,
        ...(waitingForLogin ? { startupDeadlineAt: null } : { lastError: Prisma.DbNull }),
        revision: { increment: 1 },
        leaseExpiresAt: this.leaseUntil(now),
      },
    });
    if (count === 0) throw new Superseded();
    this.log.warn(
      `managed runner ${mapping.id}: idle${asked ? ' and asked to sleep' : ''}${waitingForLogin ? ' while it waits for a login' : ''}; `
        + `draining generation ${mapping.generation} to sleep`,
    );
    return { next: await this.reread(mapping.id) };
  }

  /**
   * DRAINING. Until the instance accepts, the drain is called off — back to READY, claims open
   * again — by demand, by work in the records, by the instance reporting work or no longer reporting,
   * or by the drain budget running out unaccepted; never while the owner's account is disabled. Once
   * it accepts it exits on its own; nothing here stops it, unless it overruns the drain time on a
   * backend whose host reports every stop it makes (`stopOverdue`). Its stop then goes through the
   * single-writer gate's own rules: its host's report of every process stopped is recorded as the
   * stop proof, the instance object is released by UID, and the mapping sleeps only once the object
   * is gone and the volume released. An instance that vanished or was replaced unobserved, or was
   * declared terminal by anything but its host, fences, as anywhere else.
   */
  private async draining(mapping: ManagedRunner, ownerDisabled = false): Promise<Step> {
    const instance = await this.backend.readInstance(mapping);
    const predecessor = this.predecessorOf(mapping);
    if (!instance) {
      const proof = stopProofFor(mapping.fencingReceipt, predecessor);
      if (!proof) return this.fence(mapping, 'PREDECESSOR_STOP_UNPROVEN', this.goneUnproven(mapping));
      const storage = await this.verifyStorage(mapping);
      const daemon = await this.storageDaemonStop(mapping, proof, storage.backing);
      if (daemon) {
        if (daemon.holders.length === 0) return { next: await this.fallAsleep(mapping, daemon.proof) };
        await this.waitForStorageDaemon(mapping, daemon.holders);
        return { done: 'DRAINING' };
      }
      const holders = await this.backend.volumeHolders(storage);
      if (holders.length > 0) return { done: 'DRAINING' };
      return { next: await this.fallAsleep(mapping, proof) };
    }
    if (instance.uid !== mapping.podUid) {
      return this.fence(mapping, 'POD_REPLACED', this.replacedUnproven(mapping, instance));
    }
    this.checkInstance(mapping, instance);
    await this.verifyStorage(mapping);
    if (instance.terminated) {
      if (!instance.stopConfirmed) {
        return this.fence(mapping, 'PREDECESSOR_STOP_UNPROVEN', this.stopUnconfirmed(instance));
      }
      let current = mapping;
      if (!stopProofFor(mapping.fencingReceipt, predecessor)) {
        const { recorded, interruptSessions } = this.observedStopRecord(mapping, instance);
        current = await this.commit(mapping, recorded, { interruptSessions });
      }
      if (instance.removing) return { done: 'DRAINING' };
      // Released by UID: a successor under the same name is never removed.
      const begun = await this.beginOperation(current, 'DELETE_POD');
      await this.backend.removeInstance(mapping);
      return { next: await this.commit(begun, { resourceOperationState: 'COMPLETED' }) };
    }
    const now = this.now();
    if (!mapping.stopAcknowledgedAt) {
      // A disabled owner's drain is never called off: its runner, refused at every door, can neither
      // accept nor be kept, and stops on its own — or, past the drain time, is stopped (`stopOverdue`).
      if (ownerDisabled) {
        await this.stopOverdue(mapping, mapping.stopRequestedAt ?? mapping.stateEnteredAt, now);
        return { done: 'DRAINING' };
      }
      const abort = await this.drainAbort(mapping, now);
      return abort ? this.abortDrain(mapping, abort) : { done: 'DRAINING' };
    }
    // Accepted: it stops by itself. Overdue is said, and forced only where the backend can (`stopOverdue`).
    const overdue = now.getTime() - mapping.stopAcknowledgedAt.getTime() > this.profile.lifecycle.drainSeconds * 1000;
    const said = this.stopsUnasked ? 'SLEEP_STOP_FORCED' : 'SLEEP_STOP_OVERDUE';
    if (overdue && (mapping.lastError as { code?: unknown } | null)?.code !== said) {
      await this.commit(mapping, { lastError: { ...managedRunnerReason(said), detail: `accepted at ${mapping.stopAcknowledgedAt.toISOString()}` } });
    }
    await this.stopOverdue(mapping, mapping.stopAcknowledgedAt, now);
    return { done: 'DRAINING' };
  }

  /**
   * A drain that is past its drain time since `since` — accepted and not yet stopped, or a disabled
   * owner's runner that has not stopped by itself — is stopped, where the backend's host reports
   * every stop it makes and the manager may ask it on its own account (`stopsUnasked`: Docker; on
   * Kubernetes nothing is forced). Asking is never the proof: the gate still waits for the host's
   * report of the exit, then removes the instance by UID, as for a runner that stopped on its own.
   */
  private async stopOverdue(mapping: ManagedRunner, since: Date, now: Date): Promise<void> {
    if (!this.stopsUnasked || now.getTime() - since.getTime() <= this.profile.lifecycle.drainSeconds * 1000) return;
    this.log.warn(`managed runner ${mapping.id}: draining past its drain time; asking ${this.backend.terms.instance} ${mapping.podUid} to stop`);
    await this.backend.stopInstance!(mapping);
  }

  /**
   * Why an unaccepted drain is called off now, or null to keep waiting for the instance. The owner's Update Now
   * (`ownerUpdateDrain`) is not called off by demand, nor by work waiting in the records: what came meanwhile waits for
   * the next generation, which wakes at once. Its instance still has to report idle, as every drain's does.
   */
  private async drainAbort(mapping: ManagedRunner, now: Date): Promise<DrainAbort | null> {
    const owners = ownerUpdateDrain(mapping);
    if (!owners && (mapping.desiredState === 'RUNNING' || mapping.demandRevision !== mapping.drainDemandRevision)) return 'DEMAND';
    if (!owners && (await managedRunnerWork(this.prisma, mapping.runnerId, now)).length > 0) return 'WORK';
    const report = await this.instanceReport(mapping, now);
    if (!report) return 'TELEMETRY_MISSING';
    // Its own upkeep (a dedupe pass) is not work: one can start in the beat after the drain began, before the instance
    // has seen the request, and the instance stops it once it accepts.
    if (!noUserWork(report)) return 'RUNNER_BUSY';
    const asked = mapping.stopRequestedAt ?? mapping.stateEnteredAt;
    if (now.getTime() - asked.getTime() > this.profile.lifecycle.drainSeconds * 1000) return 'NOT_ACKNOWLEDGED';
    return null;
  }

  /**
   * Back to READY, the runner never having stopped — or back to STARTING, waiting for a login, when
   * that is what it drained from (`beginDrain`), with a fresh startup deadline. Only while the instance
   * has not accepted: that acceptance is the other conditional write on this column, so exactly one of
   * the two lands.
   */
  private async abortDrain(mapping: ManagedRunner, why: DrainAbort): Promise<Step> {
    const now = this.now();
    const back = (mapping.lastError as { code?: unknown } | null)?.code === MODEL_UNAVAILABLE ? 'STARTING' : 'READY';
    const { count } = await this.prisma.managedRunner.updateMany({
      where: { id: mapping.id, revision: mapping.revision, leaseHolder: this.holder, managementState: 'DRAINING', stopAcknowledgedAt: null },
      data: {
        managementState: back,
        ...(back === 'STARTING' ? { startupDeadlineAt: new Date(now.getTime() + this.profile.lifecycle.startupDeadlineSeconds * 1000) } : {}),
        // Demand wants it running; anything else ends this attempt, and the idle interval starts over.
        desiredState: 'RUNNING',
        stateEnteredAt: now,
        drainDemandRevision: null,
        stopRequestedAt: null,
        imageRollTo: null,
        revision: { increment: 1 },
        leaseExpiresAt: this.leaseUntil(now),
      },
    });
    if (count === 0) throw new Superseded();
    this.log.warn(`managed runner ${mapping.id}: drain to sleep called off (${why}); ${back} again`);
    return back === 'READY' ? { done: 'READY' } : { next: await this.reread(mapping.id) };
  }

  /**
   * The drained instance is proven stopped, its object gone and its volume released: generation N is
   * retired on that proof and N+1 reserved, exactly as the single-writer gate advances (its credential
   * replaced by one nobody holds), and in the same transaction its compute share goes back to the
   * pool. The storage share, the data volume, the runner row and the workspace stay. SLEEPING — and if
   * demand came while it drained, the next step wakes it at once with that demand.
   */
  private async fallAsleep(mapping: ManagedRunner, proof: ManagedRunnerStopProof): Promise<ManagedRunner> {
    const now = this.now();
    const held = readReservation(mapping.reservation);
    const compute = computeOf(held);
    await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const { count } = await tx.managedRunner.updateMany({
          where: { id: mapping.id, revision: mapping.revision, leaseHolder: this.holder, generation: mapping.generation, podUid: mapping.podUid, managementState: 'DRAINING' },
          data: {
            generation: { increment: 1 },
            podName: null,
            podUid: null,
            nodeName: null,
            nodeUid: null,
            fencingReceipt: { ...proof, retiredAt: now.toISOString() } as unknown as Prisma.InputJsonValue,
            managementState: 'SLEEPING',
            // An image roll's drain wakes at once, as the next generation on the current image (rollPreviousImage).
            ...(mapping.imageRollTo ? { desiredState: 'RUNNING' as const, imageRollTo: null } : {}),
            stateEnteredAt: now,
            attempt: 0,
            nextAttemptAt: null,
            startupDeadlineAt: null,
            // Asleep while it waits for a login, it still says so: the sign-in is what it needs.
            ...((mapping.lastError as { code?: unknown } | null)?.code === MODEL_UNAVAILABLE ? {} : { lastError: Prisma.DbNull }),
            drainDemandRevision: null,
            stopRequestedAt: null,
            stopAcknowledgedAt: null,
            ...(held ? { reservation: { ...held, compute: null } as unknown as Prisma.InputJsonValue } : {}),
            ...this.settled(mapping),
            revision: { increment: 1 },
            leaseExpiresAt: this.leaseUntil(now),
          },
        });
        if (count === 0) throw new Superseded();
        await tx.runner.update({ where: { id: mapping.runnerId }, data: { tokenHash: sha256(generateToken(32)) } });
        // The drive's mount credential of this generation goes with its runner credential (§8.2).
        await revokeDriveMountCredentials(tx, mapping.runnerId, mapping.generation + 1);
        if (held && compute) await releaseCapacity(tx, held.pool, compute, null);
      },
      loggedRetry(this.log, 'managedRunners.fallAsleep'),
    );
    this.log.warn(`managed runner ${mapping.id}: asleep; generation ${mapping.generation} stopped (${proof.kind}), compute released, volume kept`);
    return this.reread(mapping.id);
  }

  /** SLEEPING: woken by demand (RUNNING desired), back through admission with the same volume and runner. */
  private async sleeping(mapping: ManagedRunner): Promise<Step> {
    if (mapping.desiredState !== 'RUNNING') return { done: 'SLEEPING' };
    const now = this.now();
    this.log.warn(`managed runner ${mapping.id}: waking for demand (generation ${mapping.generation})`);
    return {
      next: await this.commit(mapping, {
        managementState: 'REQUESTED',
        stateEnteredAt: now,
        attempt: 0,
        nextAttemptAt: null,
        startupDeadlineAt: null,
        lastError: Prisma.DbNull,
      }),
    };
  }

  // ── a disabled owner ───────────────────────────────────────────────────────────────────────

  /**
   * A step for a mapping whose owner an administrator disabled (`User.disabledAt`, docs/google-sign-in-
   * design.md §5.5). Its runner is refused at every door — a claim answered 403 ACCOUNT_DISABLED is a
   * permanent failure to the runner, which stops claiming, drains and exits on its own — and the
   * mapping is driven to sleep, never towards READY: no volume, credential or instance is created and
   * nothing is admitted.
   *
   *   - An instance, recorded or found under its name, drains: the drain a sleep takes, except that it
   *     is never called off and waits for no idle report. It ends as a sleep ends: its host's report of
   *     the stop is recorded as the proof, the instance object is removed by UID, and only once it is
   *     gone and the volume released is the generation retired and compute given back (`draining`,
   *     `fallAsleep`). An instance gone or declared terminal without that report fences, as anywhere.
   *   - Without one: SLEEPING at once, compute it holds given back — unless an instance create may
   *     still commit, which keeps the share and the mapping where they are until an instance is seen.
   *   - Asleep, it stays asleep: a wake desired before the account was disabled is dropped.
   *   - FENCING still waits for its proof; once it is proven, the next step puts the mapping to sleep.
   *
   * The data volume with its storage share, the runner row and its workspaces stay. Enabled
   * again, it is an ordinary sleeping mapping: demand wakes it on the same volume and runner.
   */
  private async whileDisabled(mapping: ManagedRunner): Promise<Step> {
    switch (mapping.managementState) {
      case 'DRAINING':
        return this.draining(mapping, true);
      case 'SLEEPING':
        if (mapping.desiredState === 'RUNNING') await this.commit(mapping, { desiredState: 'SLEEPING' });
        return { done: 'SLEEPING' };
      case 'FENCING':
        return (await this.replacePredecessor(mapping)) ?? { done: 'FENCING' };
      default:
        return this.stopForDisabledOwner(mapping);
    }
  }

  /** REQUESTED, WAITING_CAPACITY, PROVISIONING, STARTING or READY, for a disabled owner (see `whileDisabled`). */
  private async stopForDisabledOwner(mapping: ManagedRunner): Promise<Step> {
    if (!mapping.podUid && mapping.pvcUid) {
      // An instance created and never recorded — a create whose answer was lost — is found under its name.
      const instance = await this.backend.readInstance(mapping);
      if (instance) return { next: await this.recordInstance(mapping, instance) };
      if (mapping.resourceOperationKind === 'CREATE_POD' && mapping.resourceOperationState === 'PENDING') return { done: 'WAITING' };
    }
    const now = this.now();
    const stopped = { attempt: 0, nextAttemptAt: null, startupDeadlineAt: null, capacityRevision: null, lastError: Prisma.DbNull };
    if (mapping.podUid) {
      this.log.warn(`managed runner ${mapping.id}: its owner's account is disabled; draining generation ${mapping.generation} to sleep`);
      return {
        next: await this.commit(mapping, {
          managementState: 'DRAINING',
          imageRollTo: null,
          desiredState: 'SLEEPING',
          stateEnteredAt: now,
          drainDemandRevision: mapping.demandRevision,
          stopRequestedAt: now,
          stopAcknowledgedAt: null,
          ...stopped,
        }),
      };
    }
    this.log.warn(`managed runner ${mapping.id}: its owner's account is disabled; asleep from ${mapping.managementState}, nothing having started`);
    await this.commitReleasingCompute(mapping, { managementState: 'SLEEPING', desiredState: 'SLEEPING', stateEnteredAt: now, ...stopped });
    return { done: 'SLEEPING' };
  }

  // ── the single-writer gate ─────────────────────────────────────────────────────────────────

  /** The recorded instance, as a proof has to name it. */
  private predecessorOf(mapping: ManagedRunner): ManagedRunnerPredecessor {
    return {
      runnerId: mapping.runnerId,
      generation: mapping.generation,
      podName: mapping.podName ?? this.backend.names(mapping.runnerId).instance,
      podUid: mapping.podUid!,
      nodeName: mapping.nodeName,
      pvcUid: mapping.pvcUid!,
      volumeHandle: mapping.volumeHandle!,
    };
  }

  /** The operator details of the gate's findings, in the backend's words. */
  private goneUnproven(mapping: ManagedRunner): string {
    return `${this.backend.terms.instance} ${mapping.podUid} of generation ${mapping.generation} is gone without a stop proof`;
  }

  private replacedUnproven(mapping: ManagedRunner, instance: ManagedInstance): string {
    return `${this.backend.terms.instance} ${mapping.podUid} was replaced by ${instance.uid} without a stop proof`;
  }

  private stopUnconfirmed(instance: ManagedInstance): string {
    return `${this.backend.terms.instance} ${instance.uid} is ${instance.phase}, but not by ${this.backend.terms.stopReport}`;
  }

  /**
   * The recorded instance of a STARTING or READY mapping is terminal, unasked: a crash, the memory
   * limit, its host or Docker restarting. One declared terminal by anything but its host proves
   * nothing about the host: FENCING. With its host's report of the stop, that report is recorded as
   * the stop proof and:
   *
   *   - wanted running, it is started again by itself. The mapping goes back to REQUESTED with the
   *     stopped instance recorded — what an owner's retry writes — and after the backoff of its
   *     attempt the single-writer gate removes that instance by UID, waits for its volume to be
   *     released and starts the next generation on the same volume and runner. Each stop spends an
   *     attempt, as a failed try on the way up does, unless the runner had stayed READY for twice the
   *     longest backoff (`stoodUp`) or had run ATTEMPT_RESET_MS since its last restart (`ranSinceRestart`);
   *     the stop that spends the last one leaves it FAILED, retryable, with its slow retry scheduled
   *     (`fail`), so a crash loop slows down there instead of stopping. Compute stays reserved
   *     throughout, as for a retry.
   *   - asked to sleep by its owner, it goes to sleep: the drain's end (`draining`) releases it.
   *
   * Every such stop is logged with its exit code and whether it ran out of memory or filled its temporary storage, and
   * the owner's reason says which, while it restarts and once it has failed. Whichever way it goes, the commit that
   * records the stop proof marks the runner row OFFLINE in the same transaction (`runnerOffline`): the instance is
   * proven stopped, so its machine is offline now, not once its heartbeat has aged.
   *
   * The stop the owner's Update Now asked for (`stopForOwnerUpdate`: their request may interrupt turns, and it is in
   * progress, and the instance is the READY one of a previous image) is no failure: wanted running, it goes back to
   * REQUESTED at once with the proof recorded and no attempt spent, no backoff and no restart reason (the status says
   * `updating`), and the same gate makes the next generation from the current image. A stop of that next generation,
   * made from the current image, is counted as any other.
   */
  private async terminated(mapping: ManagedRunner, instance: ManagedInstance): Promise<Step> {
    if (!instance.stopConfirmed) {
      return this.fence(mapping, 'PREDECESSOR_STOP_UNPROVEN', this.stopUnconfirmed(instance));
    }
    const now = this.now();
    const { recorded, interruptSessions } = this.observedStopRecord(mapping, instance);
    const detail = `${this.backend.terms.instance} ${instance.uid} is ${instance.phase}${instance.exit?.message ? `: ${instance.exit.message}` : ''}`;
    const outOfMemory = instance.exit?.outOfMemory === true;
    const storageFull = !outOfMemory && instance.exit?.storageFull === true;
    // Self-healing fallback: when an instance created without init-volume fails during startup
    // (for example due to directory ownership or mode errors), clear volumeInitializedAt so the
    // retry and any subsequent owner retry or wake re-run init-volume before returning to the fast path.
    const resetVolumeInit = mapping.managementState === 'STARTING'
      && instance.omittedVolumeInit === true
      && !outOfMemory
      && !storageFull
      && instance.exit?.code !== 0;
    const volumeInitUpdate = resetVolumeInit ? { volumeInitializedAt: null } : {};
    if (resetVolumeInit) {
      this.log.warn(`managed runner ${mapping.id}: startup failed without init-volume; clearing volumeInitializedAt so the next start runs init-volume`);
    }
    const volumeFailure = this.volumeStartFailure(mapping, instance);
    const cause = outOfMemory ? 'out of memory' : storageFull ? 'evicted for full temporary storage'
      : volumeFailure ? `its data volume not opened: ${volumeFailure}` : 'not out of memory';
    const stopped = `managed runner ${mapping.id}: POD_TERMINATED: ${this.backend.terms.instance} ${instance.uid} of generation ${mapping.generation} `
      + `stopped in ${mapping.managementState} with exit code ${instance.exit?.code ?? 'unknown'}, ${cause}`;
    const stoppedOptions = { runnerOffline: true, interruptSessions };
    if (instance.vmShape && (instance.exit?.code === 64 || instance.exit?.code === 71)) {
      const code = instance.exit.code === 64 ? 'VM_LAUNCH_CONFIG' : 'VM_VOLUME_SIGNATURE';
      return this.fail(mapping, code, `${detail}, launcher exit ${instance.exit.code}`, { ...recorded, attempt: mapping.attempt + 1 }, stoppedOptions);
    }
    if (mapping.desiredState !== 'RUNNING') {
      this.log.warn(`${stopped}; its owner asked it to sleep, so it goes to sleep`);
      return {
        next: await this.commit(mapping, { ...recorded, ...volumeInitUpdate, managementState: 'DRAINING', imageRollTo: null, stateEnteredAt: now, drainDemandRevision: mapping.demandRevision, lastError: Prisma.DbNull }, stoppedOptions),
      };
    }
    if (!outOfMemory && mapping.managementState === 'READY' && instance.previousImage && ownerUpdatePending(mapping) && mapping.updateInterruptTurns) {
      this.log.warn(`${stopped}; stopped for its owner's Update Now, so generation ${mapping.generation + 1} is started on the same volume from the current image`);
      // The exit after the owner's stop was asked (stopForOwnerUpdate) is that stop's acknowledgement.
      const asked = !!mapping.stopRequestedAt && mapping.stopRequestedAt.getTime() >= mapping.updateRequestedAt!.getTime();
      return {
        next: await this.commit(mapping, {
          ...recorded,
          ...(asked ? { stopAcknowledgedAt: now } : {}),
          managementState: 'REQUESTED',
          stateEnteredAt: now,
          attempt: 0,
          nextAttemptAt: null,
          startupDeadlineAt: null,
          lastError: Prisma.DbNull,
        }, stoppedOptions),
      };
    }
    const { maxAttempts } = this.profile.lifecycle;
    const attempt = (this.stoodUp(mapping) || this.ranSinceRestart(mapping) ? 0 : mapping.attempt) + 1;
    if (attempt >= maxAttempts) {
      this.log.warn(`${stopped}; FAILED: attempt ${attempt} of ${maxAttempts} in a row; tried again in ${Math.round(slowRetryDelayMs(attempt - maxAttempts) / 60_000)} min while work is waiting`);
      const code = outOfMemory ? 'POD_OUT_OF_MEMORY' : storageFull ? 'POD_STORAGE_FULL' : 'POD_TERMINATED';
      return this.fail(mapping, volumeFailure ? volumeReason('POD_VOLUME_FAILED', volumeFailure) : code, volumeFailure ? `${detail}: ${volumeFailure}` : detail, { ...recorded, ...volumeInitUpdate, attempt }, stoppedOptions);
    }
    const delayMs = this.backoffDelay(attempt);
    this.log.warn(`${stopped}; starting generation ${mapping.generation + 1} on the same volume in ${Math.ceil(delayMs / 1000)} s (attempt ${attempt} of ${maxAttempts})`);
    await this.commit(mapping, {
      ...recorded,
      ...volumeInitUpdate,
      managementState: 'REQUESTED',
      stateEnteredAt: now,
      attempt,
      nextAttemptAt: new Date(now.getTime() + delayMs),
      startupDeadlineAt: null,
      lastError: volumeFailure
        ? { ...volumeReason('POD_RESTARTING_VOLUME_FAILED', volumeFailure), detail: `${detail}: ${volumeFailure}` }
        : { ...managedRunnerReason(outOfMemory ? 'POD_RESTARTING_OUT_OF_MEMORY' : storageFull ? 'POD_RESTARTING_STORAGE_FULL' : 'POD_RESTARTING'), detail },
    }, stoppedOptions);
    return { done: 'BACKOFF' };
  }

  /**
   * Why `instance`'s volume did not open, when that is what the manager stopped it for: the reason `whileMounting`
   * recorded for this very instance, kept through a wait since (`restartReason`). Null for any other stop.
   */
  private volumeStartFailure(mapping: ManagedRunner, instance: ManagedInstance): string | null {
    const said = this.restartReason(mapping) as { code?: unknown; detail?: unknown };
    const about = this.volumeFailureOf(instance);
    return said.code === 'POD_RESTARTING_VOLUME_FAILED' && typeof said.detail === 'string' && said.detail.startsWith(about)
      ? said.detail.slice(about.length)
      : null;
  }

  private volumeFailureOf(instance: ManagedInstance): string {
    return `${this.backend.terms.instance} ${instance.uid} never ran: `;
  }

  /** The stop history rides the proof through READY, where the display reason is cleared. */
  private observedStopRecord(mapping: ManagedRunner, instance: ManagedInstance) {
    // The node a direct-attached volume's daemon record is compared with: a Pod may have been placed since the last
    // pass that recorded it.
    const node = instance.vmShape && instance.node ? { nodeName: instance.node } : {};
    const predecessor = { ...this.predecessorOf(mapping), ...node };
    const proof = stopProofFor(mapping.fencingReceipt, predecessor);
    const outOfMemory = instance.exit?.outOfMemory === true;
    const stoodUp = this.stoodUp(mapping);
    const previous = mapping.fencingReceipt;
    const stop = proof ?? this.backend.observedStop(predecessor, instance, this.now());
    return {
      recorded: {
        fencingReceipt: {
          ...stop, ...(stop.kind === 'OBSERVED_STOP' && outOfMemory ? { outOfMemory: true } : {}),
        } as unknown as Prisma.InputJsonValue,
        ...(outOfMemory ? { concurrencyCap: 1 } : stoodUp ? { concurrencyCap: null } : {}),
        ...node,
      },
      interruptSessions: !proof && outOfMemory && !stoodUp && mapping.concurrencyCap !== null
        && wasOutOfMemoryStop(previous) && previous.predecessor.generation === mapping.generation - 1,
    };
  }

  /**
   * READY for at least twice the longest backoff: what it took to get there no longer counts against
   * its next stop, as the kubelet starts a crash loop's backoff again after twice its ceiling.
   */
  private stoodUp(mapping: ManagedRunner): boolean {
    return mapping.managementState === 'READY'
      && this.now().getTime() - mapping.stateEnteredAt.getTime() >= 2 * this.profile.lifecycle.backoffMaxSeconds * 1000;
  }

  /**
   * No stop for ATTEMPT_RESET_MS since its last restart: what it took to get there no longer counts against its next
   * stop, in whatever state that stop finds it. The restart is when the single-writer gate retired the generation
   * before it (`advance`: the recorded proof's `retiredAt`), so a slow retry's own wait, hours long, is not counted
   * as running and the slow tier's delays still grow. A first generation, never restarted, has none.
   */
  private ranSinceRestart(mapping: ManagedRunner): boolean {
    const retiredAt = (mapping.fencingReceipt as { retiredAt?: unknown } | null)?.retiredAt;
    if (typeof retiredAt !== 'string') return false;
    const at = Date.parse(retiredAt);
    return Number.isFinite(at) && this.now().getTime() - at >= ATTEMPT_RESET_MS;
  }

  /**
   * The reason an automatic restart stands under until the runner is READY: the stored reason itself,
   * or the one a wait on the restart's way carries (`waitReason`), so that the restart's reason comes
   * back when the wait ends. A start nobody restarted — a wake, an owner's retry — has none.
   */
  private restartReason(mapping: ManagedRunner): Prisma.InputJsonValue | typeof Prisma.DbNull {
    const stored = mapping.lastError as { restart?: unknown } | null;
    if (restartingReason(stored)) return stored as Prisma.InputJsonValue;
    return restartingReason(stored?.restart) ? (stored!.restart as Prisma.InputJsonValue) : Prisma.DbNull;
  }

  /**
   * The reason for a wait that ends by itself while the runner is being started: its volume still
   * detaching or held by something else, the environment's cap on what it holds, a transient error.
   * The owner reads it while it lasts. On an automatic restart's way it also carries the restart's own
   * reason (`restart`, which no client is shown), and `restartReason` gives that back once the wait is
   * over. Kept in the reason itself, it goes wherever the reason goes: READY, a failure, a fence or a
   * sleep replaces it, restart and all.
   */
  private waitReason(mapping: ManagedRunner, code: string, detail?: string): Prisma.InputJsonValue {
    const restart = this.restartReason(mapping);
    return {
      ...managedRunnerReason(code),
      ...(detail === undefined ? {} : { detail }),
      ...(restart === Prisma.DbNull ? {} : { restart: restart as Prisma.InputJsonValue }),
    };
  }

  /**
   * Retire the recorded instance (`mapping.podUid`, generation N) and advance to generation N+1, if
   * and only if it is proven stopped (see the class comment). Answers null when there is nothing to
   * do because the instance is still running and the mapping is not fencing — a retry waits on it.
   */
  private async replacePredecessor(mapping: ManagedRunner): Promise<Step | null> {
    const predecessor = this.predecessorOf(mapping);
    const instance = await this.backend.readInstance(mapping);
    if (instance && instance.uid !== mapping.podUid) {
      return this.fence(mapping, 'POD_REPLACED', this.replacedUnproven(mapping, instance));
    }
    let proof = stopProofFor(mapping.fencingReceipt, predecessor);
    if (instance) {
      // Placed since the last pass that recorded it. A receipt for a storage daemon no record names is checked
      // against this node, which nothing can tell once the instance is gone.
      if (instance.vmShape && instance.node && !mapping.nodeName) return { next: await this.commit(mapping, { nodeName: instance.node }) };
      if (instance.stopConfirmed) {
        let current = mapping;
        if (!proof) {
          const { recorded, interruptSessions } = this.observedStopRecord(mapping, instance);
          current = await this.commit(mapping, recorded, { interruptSessions });
        }
        if (instance.removing) return { done: 'WAITING', transientWait: 'INSTANCE_REMOVING' };
        // Released by UID: a successor under the same name is never removed.
        const begun = await this.beginOperation(current, 'DELETE_POD');
        await this.backend.removeInstance(mapping);
        return { next: await this.commit(begun, { resourceOperationState: 'COMPLETED' }) };
      }
      if (instance.terminated) {
        return this.fence(mapping, 'PREDECESSOR_STOP_UNPROVEN', this.stopUnconfirmed(instance));
      }
      // Still there and not stopped: a retry waits on it; a fencing mapping waits for its removal.
      return mapping.managementState === 'FENCING' ? { done: 'FENCING' } : null;
    }
    // The instance object is gone.
    const storage = await this.verifyStorage(mapping);
    if (!proof) {
      if (mapping.managementState !== 'FENCING') {
        return this.fence(mapping, 'PREDECESSOR_STOP_UNPROVEN', this.goneUnproven(mapping));
      }
      const received = await this.receivedFencing(mapping, predecessor, storage.backing);
      if (!received) return { done: 'FENCING' };
      proof = received.proof;
      mapping = received.mapping;
    }
    const daemon = await this.storageDaemonStop(mapping, proof, storage.backing);
    if (daemon) {
      if (daemon.holders.length === 0) return { next: await this.advance(mapping, daemon.proof) };
      await this.waitForStorageDaemon(mapping, daemon.holders);
      return { done: mapping.managementState === 'FENCING' ? 'FENCING' : 'WAITING' };
    }
    const holders = await this.backend.volumeHolders(storage);
    if (holders.length > 0) {
      if ((mapping.lastError as { code?: unknown } | null)?.code !== 'VOLUME_STILL_ATTACHED') {
        await this.commit(mapping, { lastError: this.waitReason(mapping, 'VOLUME_STILL_ATTACHED', holders.join(', ')) });
      }
      return { done: mapping.managementState === 'FENCING' ? 'FENCING' : 'WAITING' };
    }
    return { next: await this.advance(mapping, proof) };
  }

  /**
   * The gate's storage condition for a predecessor whose volume was direct-attached: nothing attached it, so the
   * record of the storage daemon that served it has to say that daemon stopped. Null for any other predecessor
   * (`volumeHolders` decides). In the record's place an operator's receipt that covers that daemon is taken — with no
   * usable record, the power-off of the node the predecessor ran on (managed-runner-fencing.ts): the one
   * `proof` already is, or one left while the gate waits on the record of an instance whose stop was observed, which
   * joins that proof. Nothing is written here: the proof answered is stored by whoever retires the generation on it.
   */
  private async storageDaemonStop(
    mapping: ManagedRunner,
    proof: ManagedRunnerStopProof,
    backing: ManagedVolumeBacking | null,
  ): Promise<{ proof: ManagedRunnerStopProof; holders: string[] } | null> {
    if (!this.backend.storageDaemonHolders) return null;
    if (fencedStorageDaemon(proof)) return { proof, holders: [] };
    const predecessor = this.predecessorOf(mapping);
    const holders = await this.backend.storageDaemonHolders(mapping, predecessor, backing);
    if (!holders?.length) return holders && { proof, holders };
    const receipt = await this.backend.readFencingReceipt(mapping, predecessor, backing, this.now());
    if (!receipt) return { proof, holders };
    const { source, verdict } = receipt;
    if (!verdict.ok) return { proof, holders: [...holders, `fencing receipt ${source} not accepted: ${verdict.problems.join('; ')}`] };
    this.log.warn(`managed runner ${mapping.id}: fencing receipt ${source} accepted in place of ${holders.join(', ')}`);
    return { proof: proof.kind === 'OBSERVED_STOP' ? { ...proof, storageReceipt: verdict.proof } : verdict.proof, holders: [] };
  }

  /** The wait for that daemon, its cause kept current. A drain that waited for a login keeps saying so: asleep, it still needs one. */
  private async waitForStorageDaemon(mapping: ManagedRunner, holders: string[]): Promise<void> {
    const detail = holders.join(', ');
    const stored = mapping.lastError as { code?: unknown; detail?: unknown } | null;
    if (stored?.code === MODEL_UNAVAILABLE || (stored?.code === 'STORAGE_DAEMON_NOT_STOPPED' && stored.detail === detail)) return;
    this.log.warn(`managed runner ${mapping.id}: generation ${mapping.generation} is not retired: ${detail}`);
    await this.commit(mapping, { lastError: this.waitReason(mapping, 'STORAGE_DAEMON_NOT_STOPPED', detail) });
  }

  /**
   * A fencing receipt for this predecessor, read where the backend has an operator leave it and
   * recorded once accepted. An unacceptable one is reported on the mapping (what was wrong goes to the
   * log) and changes nothing. With none, a direct-attached predecessor's mapping says which one its storage daemon needs.
   */
  private async receivedFencing(
    mapping: ManagedRunner,
    predecessor: ManagedRunnerPredecessor,
    backing: ManagedVolumeBacking,
  ): Promise<{ mapping: ManagedRunner; proof: ManagedRunnerStopProof } | null> {
    const receipt = await this.backend.readFencingReceipt(mapping, predecessor, backing, this.now());
    if (!receipt) {
      const holders = await this.backend.storageDaemonHolders?.(mapping, predecessor, backing);
      const detail = `${this.goneUnproven(mapping)}: ${holders?.join(', ')}`;
      if (holders?.length && (mapping.lastError as { detail?: unknown } | null)?.detail !== detail) {
        await this.commit(mapping, { lastError: { ...managedRunnerReason('PREDECESSOR_STOP_UNPROVEN'), detail } });
      }
      return null;
    }
    const { verdict } = receipt;
    if (!verdict.ok) {
      const detail = verdict.problems.join('; ');
      const stored = mapping.lastError as { code?: unknown; detail?: unknown } | null;
      if (stored?.code !== 'FENCING_RECEIPT_INVALID' || stored.detail !== detail) {
        this.log.warn(`managed runner ${mapping.id}: fencing receipt ${receipt.source} not accepted: ${detail}`);
        await this.commit(mapping, { lastError: { ...managedRunnerReason('FENCING_RECEIPT_INVALID'), detail } });
      }
      return null;
    }
    const current = await this.commit(mapping, { fencingReceipt: verdict.proof as unknown as Prisma.InputJsonValue });
    return { mapping: current, proof: verdict.proof };
  }

  /**
   * FENCING: no instance of this mapping is authorized until a stop is proven. In the same
   * transaction the runner credential the predecessor holds is replaced by one nobody holds, so the
   * predecessor's requests fail from now on whatever state the mapping later passes through; the
   * next generation's credential arrives with its own bootstrap credential. The disk, the bootstrap
   * credential and the instance object stay where they are.
   */
  private async fence(mapping: ManagedRunner, code: string, detail: string): Promise<Step> {
    if (mapping.managementState === 'FENCING') {
      if ((mapping.lastError as { code?: unknown } | null)?.code !== code) {
        await this.commit(mapping, { lastError: { ...managedRunnerReason(code), detail } });
      }
      return { done: 'FENCING' };
    }
    this.log.warn(`managed runner ${mapping.id}: FENCING: ${code}: ${detail}`);
    const now = this.now();
    await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const { count } = await tx.managedRunner.updateMany({
          where: { id: mapping.id, revision: mapping.revision, leaseHolder: this.holder },
          data: {
            managementState: 'FENCING',
            stateEnteredAt: now,
            nextAttemptAt: null,
            startupDeadlineAt: null,
            lastError: { ...managedRunnerReason(code), detail },
            revision: { increment: 1 },
            leaseExpiresAt: this.leaseUntil(now),
          },
        });
        if (count === 0) throw new Superseded();
        await tx.runner.update({ where: { id: mapping.runnerId }, data: { tokenHash: sha256(generateToken(32)) } });
        // The drive's mount credential of this generation goes with its runner credential (§8.2).
        await revokeDriveMountCredentials(tx, mapping.runnerId, mapping.generation + 1);
      },
      loggedRetry(this.log, 'managedRunners.fence'),
    );
    return { done: 'FENCING' };
  }

  /**
   * The gate opens: generation N is retired on `proof`, and N+1 is reserved in the same
   * compare-and-set — no instance recorded, REQUESTED. A retry, an owner's or the manager's own
   * after a stop (`terminated`), carries its attempts and reason over; a fencing receipt starts a
   * fresh budget. The retired credential is replaced by one nobody holds; N+1's is issued with its
   * own bootstrap credential once N's is removed.
   */
  private async advance(mapping: ManagedRunner, proof: ManagedRunnerStopProof): Promise<ManagedRunner> {
    const now = this.now();
    const retried = mapping.managementState === 'REQUESTED';
    await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const { count } = await tx.managedRunner.updateMany({
          where: { id: mapping.id, revision: mapping.revision, leaseHolder: this.holder, generation: mapping.generation, podUid: mapping.podUid },
          data: {
            generation: { increment: 1 },
            podName: null,
            podUid: null,
            nodeName: null,
            nodeUid: null,
            fencingReceipt: { ...proof, retiredAt: now.toISOString() } as unknown as Prisma.InputJsonValue,
            managementState: 'REQUESTED',
            stateEnteredAt: now,
            attempt: retried ? mapping.attempt : 0,
            nextAttemptAt: null,
            startupDeadlineAt: null,
            lastError: this.restartReason(mapping),
            ...this.settled(mapping),
            revision: { increment: 1 },
            leaseExpiresAt: this.leaseUntil(now),
          },
        });
        if (count === 0) throw new Superseded();
        await tx.runner.update({ where: { id: mapping.runnerId }, data: { tokenHash: sha256(generateToken(32)) } });
        // The drive's mount credential of this generation goes with its runner credential (§8.2).
        await revokeDriveMountCredentials(tx, mapping.runnerId, mapping.generation + 1);
      },
      loggedRetry(this.log, 'managedRunners.advanceGeneration'),
    );
    this.log.warn(`managed runner ${mapping.id}: generation ${mapping.generation} retired (${proof.kind}); generation ${mapping.generation + 1} reserved`);
    return this.reread(mapping.id);
  }

  /**
   * The bootstrap credential of a generation the gate retired (`credential`, as just read): removed, by UID, before
   * this generation's is issued. It stopped working when the generation advanced. One `retired` for its name alone goes
   * the same way.
   */
  private async replaceRetiredCredential(mapping: ManagedRunner, credential: ManagedCredential | null): Promise<Step | null> {
    if (mapping.podUid) return null;
    if (!credential) return null;
    if (!credential.retired && (credential.generation === null || credential.generation >= mapping.generation)) return null;
    // Not this runner's: ensureCredential reports the conflict.
    if (credential.ownerId !== mapping.ownerId || credential.runnerId !== mapping.runnerId) return null;
    if (credential.removing) return this.waitWithin(mapping, 'CREDENTIAL_REMOVING');
    const begun = await this.beginOperation(mapping, 'DELETE_SECRET');
    await this.backend.removeCredential(mapping, credential);
    return { next: await this.commit(begun, { resourceOperationState: 'COMPLETED' }) };
  }

  // ── an administrator's switch to a restored volume ─────────────────────────────────────────

  /**
   * Switch the mapping's data volume to the restored one an administrator verified (managed-runner-volume-switch.ts;
   * docs/managed-runner-kubernetes-operations.md, "Put a restored volume back under its runner"). A volume under the
   * runner's name with another identity is a conflict the manager never resolves by itself; this is an operator's
   * review of it, made explicit and recorded.
   *
   * Under the mapping's lease, with a holder of its own, so that no pass of this replica or another runs beside it.
   * Each check below refuses the switch (ManagedVolumeSwitchRefused) with nothing written:
   *
   *   - the mapping's state (`volumeSwitchStateProblem`) and the revision the administrator read; a stopped instance
   *     it still records only with the stop proof the gate itself would need (`stopProofFor`);
   *   - the volume under the runner's name (`readReplacement`): the one the administrator verified and not the
   *     recorded one, bound, with the marks every pass checks the mapping's volume for, its storage made for it;
   *   - no other mapping records it, its storage or its handle;
   *   - nothing holds it, no instance of the runner exists, and nothing holds the recorded volume
   *     (`recordedVolumeHolders`);
   *   - the single-instance guard is in force for it: the runner's template on it, under another name, is refused.
   *
   * Then one transaction records the new volume, its storage and its handle, and leaves the mapping SLEEPING. A
   * stopped instance it still recorded is retired on its proof there, as a sleep retires one: the generation
   * advances, the credential nobody may hold any more is replaced and its compute is given back. One `activity` row
   * records who switched which mapping, when, from which volume to which. The runner row, workspace, storage share
   * and desired state stay: the next wake starts the reserved generation on the new volume through the usual gate,
   * at once if demand is waiting.
   */
  async switchVolume(request: ManagedVolumeSwitchRequest): Promise<ManagedVolumeSwitchOutcome> {
    if (!this.backend.readReplacement || !this.backend.recordedVolumeHolders) {
      throw new ManagedVolumeSwitchRefused('NOT_APPLICABLE', `the ${this.backend.name} backend has no volume switch`);
    }
    // The same request again, already applied: answered as it stands, from a read. Its switch kicked the manager, whose
    // pass may hold the lease right now; a retry of an answer that was lost must not be refused for that.
    const current = await this.prisma.managedRunner.findUnique({ where: { id: request.mappingId } });
    if (current && current.lastRequestKey === request.idempotencyKey && current.pvcUid === request.volumeUid) {
      return { replayed: true, mapping: current, from: null, to: recordedVolume(current)!, at: null };
    }
    const holder = `${this.holder}/volume-switch/${randomUUID()}`;
    const leased = await this.acquireLease(request.mappingId, holder);
    if (!leased) {
      const found = await this.prisma.managedRunner.findUnique({ where: { id: request.mappingId }, select: { backend: true, clusterKey: true, namespace: true } });
      if (found && found.backend !== this.backend.name) {
        throw new ManagedVolumeSwitchRefused('NOT_APPLICABLE', `the mapping is a ${found.backend} one, and this server runs ${this.backend.name}`);
      }
      if (found && !this.owns(found)) {
        throw new ManagedVolumeSwitchRefused('NOT_APPLICABLE', `the mapping is on ${found.clusterKey}/${found.namespace}, not this manager's ${this.backend.location.clusterKey}/${this.backend.location.namespace}`);
      }
      throw new ManagedVolumeSwitchRefused('MAPPING_BUSY', found ? "another manager pass holds the mapping's lease" : 'the mapping is gone');
    }
    try {
      return await this.switchLeased(leased, request, holder);
    } catch (error) {
      if (error instanceof ManagedVolumeSwitchRefused || error instanceof ManagedVolumeSwitchRevisionMoved) throw error;
      const failure = this.backend.failure(error);
      if (failure) throw new ManagedVolumeSwitchRefused('BACKEND_UNAVAILABLE', failure.retryable ? (error as Error).message : failure.log);
      throw error;
    } finally {
      await this.releaseLease(request.mappingId, holder).catch((error: Error) =>
        this.log.warn(`managed runner ${request.mappingId}: switch lease not released (it expires on its own): ${error.message}`),
      );
    }
  }

  private async switchLeased(mapping: ManagedRunner, request: ManagedVolumeSwitchRequest, holder: string): Promise<ManagedVolumeSwitchOutcome> {
    const refuse = (check: VolumeSwitchCheck, detail: string) => new ManagedVolumeSwitchRefused(check, detail);
    // Applied by another request with this key between the read in `switchVolume` and the lease.
    if (mapping.lastRequestKey === request.idempotencyKey && mapping.pvcUid === request.volumeUid) {
      return { replayed: true, mapping, from: null, to: recordedVolume(mapping)!, at: null };
    }
    if (mapping.revision !== request.revision) throw new ManagedVolumeSwitchRevisionMoved(mapping.revision);
    const state = volumeSwitchStateProblem(mapping, request.confirmReplacement);
    if (state) throw refuse(state.check, state.detail);
    const { terms } = this.backend;
    // A stopped instance still recorded (FAILED after it stopped): only on the proof the gate would need.
    // When no stop proof is recorded on the mapping yet (e.g. a node reboot left the mapping FAILED and the
    // volume is already being replaced), also accept a valid operator fencing receipt bound to that predecessor.
    // For a direct-attached volume the backend accepts only one that covers its storage daemon, and a proof already
    // recorded still has to pass `storageDaemonStop` below.
    const predecessor = mapping.podUid ? this.predecessorOf(mapping) : null;
    let proof = predecessor ? stopProofFor(mapping.fencingReceipt, predecessor) : null;
    if (predecessor && !proof) {
      const receipt = await this.backend.readFencingReceipt(mapping, predecessor, null, this.now());
      if (receipt) {
        if (!receipt.verdict.ok) {
          throw refuse(
            'RECORDED_VOLUME_IN_USE',
            `fencing receipt ${receipt.source} for ${terms.instance} ${mapping.podUid} of generation ${mapping.generation} is not valid: ${receipt.verdict.problems.join('; ')}`,
          );
        }
        proof = receipt.verdict.proof;
      }
    }
    if (predecessor && !proof) {
      throw refuse('RECORDED_VOLUME_IN_USE', `nothing proves ${terms.instance} ${mapping.podUid} of generation ${mapping.generation} stopped`);
    }

    const found = await this.backend.readReplacement!(mapping);
    const name = `${terms.volume} ${mapping.pvcName}`;
    if (!found) throw refuse('VOLUME_NOT_FOUND', `no ${name} in ${mapping.namespace}`);
    const { volume, backing } = found;
    if (volume.uid === mapping.pvcUid) throw refuse('VOLUME_ALREADY_RECORDED', `${name} is ${volume.uid}, the recorded one`);
    if (volume.uid !== request.volumeUid) throw refuse('VOLUME_NOT_VERIFIED', `${name} is ${volume.uid}, not ${request.volumeUid}`);
    if (found.removing) throw refuse('VOLUME_NOT_FOUND', `${name} (${volume.uid}) is being deleted`);
    if (!volume.boundTo || !backing) {
      throw refuse('VOLUME_NOT_BOUND', volume.boundTo ? `${terms.backing} ${volume.boundTo} of ${name} cannot be read` : `${name} is not bound`);
    }
    if (found.problem) throw refuse('VOLUME_NOT_THIS_RUNNERS', found.problem);
    const elsewhere = await this.prisma.managedRunner.findFirst({
      where: { id: { not: mapping.id }, OR: [{ pvcUid: volume.uid }, { pvUid: backing.uid }, { volumeHandle: backing.handle }] },
      select: { id: true },
    });
    if (elsewhere) {
      throw refuse('VOLUME_OF_ANOTHER_ACCOUNT', `another managed runner's mapping records ${name} (${volume.uid}), its ${terms.backing} ${volume.boundTo} or its handle`);
    }
    if (found.foreign) throw refuse('VOLUME_OF_ANOTHER_ACCOUNT', found.foreign);
    const holders = await this.backend.volumeHolders({ volume, backing });
    if (holders.length > 0) throw refuse('VOLUME_IN_USE', `${name} (${volume.uid}) is held by ${holders.join(', ')}`);
    const instance = await this.backend.readInstance(mapping);
    if (instance) throw refuse('RECORDED_VOLUME_IN_USE', `${terms.instance} ${instance.name} (${instance.uid}) still exists`);
    const recordedHolders = await this.backend.recordedVolumeHolders!(mapping, found);
    if (recordedHolders.length > 0) {
      throw refuse('RECORDED_VOLUME_IN_USE', `the recorded ${terms.backing} ${mapping.pvUid} (${mapping.volumeHandle}) is held by ${recordedHolders.join(', ')}`);
    }
    const daemon = proof && (await this.storageDaemonStop(mapping, proof, null));
    if (daemon) {
      if (daemon.holders.length > 0) {
        throw refuse('RECORDED_VOLUME_IN_USE', `the recorded ${terms.backing} ${mapping.pvUid} (${mapping.volumeHandle}) is not proven released: ${daemon.holders.join(', ')}`);
      }
      proof = daemon.proof;
    }
    try {
      await this.backend.requireInstanceGuard({ ...mapping, pvcUid: volume.uid, volumeInitializedAt: null });
    } catch (error) {
      if (error instanceof ManagedRunnerConflict) throw refuse('ADMISSION_GUARD_MISSING', `${error.code}: ${error.detail}`);
      throw error;
    }
    return this.commitSwitch(mapping, request, holder, { volume, backing }, proof);
  }

  /**
   * The switch, in one transaction: the mapping by a compare-and-set on what the checks read (revision, the switch's
   * lease, state, generation and recorded instance), the runner's credential when a stopped instance is retired,
   * the pool's compute share when one is still held, and the audit row.
   */
  private async commitSwitch(
    mapping: ManagedRunner,
    request: ManagedVolumeSwitchRequest,
    holder: string,
    to: VerifiedVolume,
    proof: ManagedRunnerStopProof | null,
  ): Promise<ManagedVolumeSwitchOutcome> {
    const now = this.now();
    const held = readReservation(mapping.reservation);
    const compute = computeOf(held);
    const from = recordedVolume(mapping)!;
    const target: SwitchedVolume = { pvcName: mapping.pvcName, pvcUid: to.volume.uid, pvName: to.volume.boundTo!, pvUid: to.backing.uid, volumeHandle: to.backing.handle };
    const retired = mapping.podUid ? { generation: mapping.generation, podUid: mapping.podUid, proof: proof!.kind } : null;
    const payload = {
      mappingId: mapping.id,
      ownerId: mapping.ownerId,
      runnerId: mapping.runnerId,
      backend: mapping.backend,
      clusterKey: mapping.clusterKey,
      namespace: mapping.namespace,
      generation: mapping.generation,
      before: {
        managementState: mapping.managementState,
        desiredState: mapping.desiredState,
        code: (mapping.lastError as { code?: string } | null)?.code ?? null,
      },
      from,
      to: target,
      retired,
      confirmedReplacement: request.confirmReplacement,
      reason: request.reason,
      idempotencyKey: request.idempotencyKey,
    };
    try {
      await withTransactionRetry(
        this.prisma,
        async (tx) => {
          const { count } = await tx.managedRunner.updateMany({
            where: {
              id: mapping.id,
              revision: mapping.revision,
              leaseHolder: holder,
              managementState: mapping.managementState,
              generation: mapping.generation,
              podUid: mapping.podUid,
            },
            data: {
              pvcUid: target.pvcUid,
              pvUid: target.pvUid,
              volumeHandle: target.volumeHandle,
              // A restored or switched volume must always run init-volume on its first start.
              volumeInitializedAt: null,
              ...(retired
                ? {
                  generation: { increment: 1 },
                  podName: null,
                  podUid: null,
                  nodeName: null,
                  nodeUid: null,
                  fencingReceipt: { ...proof!, retiredAt: now.toISOString() } as unknown as Prisma.InputJsonValue,
                }
                : {}),
              managementState: 'SLEEPING',
              stateEnteredAt: now,
              attempt: 0,
              nextAttemptAt: null,
              startupDeadlineAt: null,
              capacityRevision: null,
              lastError: Prisma.DbNull,
              drainDemandRevision: null,
              stopRequestedAt: null,
              stopAcknowledgedAt: null,
              ...(held && compute ? { reservation: { ...held, compute: null } as unknown as Prisma.InputJsonValue } : {}),
              lastRequestKey: request.idempotencyKey,
              revision: { increment: 1 },
              leaseExpiresAt: this.leaseUntil(now),
            },
          });
          if (count === 0) throw new Superseded();
          if (retired) await tx.runner.update({ where: { id: mapping.runnerId }, data: { tokenHash: sha256(generateToken(32)) } });
          // The drive's mount credential of the retired generation goes with its runner credential (§8.2).
          if (retired) await revokeDriveMountCredentials(tx, mapping.runnerId, mapping.generation + 1);
          if (held && compute) await releaseCapacity(tx, held.pool, compute, null);
          await tx.activity.create({
            data: {
              actorId: request.actorId,
              type: MANAGED_RUNNER_VOLUME_SWITCHED_ACTIVITY,
              payload: payload as unknown as Prisma.InputJsonValue,
              credentialKind: 'LOGIN',
              createdAt: now,
            },
          });
        },
        loggedRetry(this.log, 'managedRunners.switchVolume'),
      );
    } catch (error) {
      if (error instanceof Superseded) throw new ManagedVolumeSwitchRevisionMoved((await this.reread(mapping.id)).revision);
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ManagedVolumeSwitchRefused('VOLUME_OF_ANOTHER_ACCOUNT', `another mapping recorded ${this.backend.terms.volume} ${target.pvcUid} or its handle meanwhile`);
      }
      throw error;
    }
    this.log.warn(
      `managed runner ${mapping.id}: data volume switched by administrator ${request.actorId} from ${this.backend.terms.volume} ${from.pvcUid} `
        + `(${from.volumeHandle}) to ${target.pvcUid} (${target.volumeHandle})`
        + `${retired ? `; generation ${retired.generation} retired (${retired.proof})` : ''}; asleep, generation ${mapping.generation + (retired ? 1 : 0)} reserved`,
    );
    return { replayed: false, mapping: await this.reread(mapping.id), from, to: target, at: now };
  }

  // ── resources ──────────────────────────────────────────────────────────────────────────────

  /**
   * The mapping's data volume: created once, adopted by identity, never recreated once its UID is recorded. Created on
   * a blank volume of the pool when one is READY (`pooledVolume`), else provisioned on demand.
   */
  private async ensureVolume(mapping: ManagedRunner): Promise<{ mapping: ManagedRunner; volume: ManagedVolume }> {
    let current = mapping;
    let volume = await this.backend.readVolume(mapping);
    if (!volume) {
      if (mapping.pvcUid) throw new ManagedRunnerConflict('PVC_MISSING', `${this.backend.terms.volume} ${mapping.pvcName} (${mapping.pvcUid}) is gone`);
      const pooled = await this.pooledVolume(mapping);
      current = pooled.mapping;
      if (pooled.volumeName) {
        volume = await this.backend.createVolume(current, { volumeName: pooled.volumeName });
      } else {
        current = await this.beginOperation(current, 'CREATE_PVC');
        volume = await this.backend.createVolume(current);
      }
    }
    const problem = this.backend.volumeProblem(volume, current);
    if (problem) throw new ManagedRunnerConflict('PVC_CONFLICT', problem);
    return { mapping: current, volume };
  }

  /**
   * The pool volume the mapping's claim is to name (`spec.volumeName`), its PV reserved for that claim; none when the
   * mapping has none claimed and the pool is off or has none READY, or when the one it claimed cannot be reserved —
   * then dropped from the pool, and the claim provisioned on demand. A claim made by an earlier pass that stopped short
   * is gone on with, whatever the pool's size now: the volume is this mapping's.
   */
  private async pooledVolume(mapping: ManagedRunner): Promise<{ mapping: ManagedRunner; volumeName?: string }> {
    const pool = this.volumePool;
    if (!pool) return { mapping };
    let current = mapping;
    let row = await pool.claimOf(mapping.id);
    if (row) {
      current = await this.beginOperation(current, 'CREATE_PVC');
    } else {
      if (!pool.enabled) return { mapping };
      // Its volume is its size's: a pool volume is the profile's default size's, and only a runner of that size takes one.
      const bytes = readReservation(mapping.reservation)?.storage?.durableBytes;
      if (bytes === undefined || !pool.fits(bytes)) return { mapping };
      const claimed = await this.claimPooledVolume(mapping, pool);
      if (!claimed) return { mapping };
      ({ mapping: current, row } = claimed);
    }
    const reserved = await pool.reserve(row);
    if (reserved === true) return { mapping: current, volumeName: row.pvName! };
    this.log.warn(`managed runner ${mapping.id}: pool volume ${row.id} not used (${reserved}); its volume is provisioned on demand`);
    await pool.drop(row, reserved);
    // The volume made on demand is blank: its first instance initializes it.
    return { mapping: await this.commit(current, { volumeInitializedAt: null }) };
  }

  /**
   * One READY pool volume CLAIMED by the mapping, and the mapping's CREATE_PVC begun with its volume counted as
   * initialized (the pool's init Pod did it: the first instance omits init-volume), in one transaction: no mapping
   * holds a claim it does not know of, and no volume is claimed twice (`ManagedVolumePool.take`). Null, with nothing
   * written, when none is READY.
   */
  private async claimPooledVolume(mapping: ManagedRunner, pool: ManagedVolumePool): Promise<{ mapping: ManagedRunner; row: VolumePoolRow } | null> {
    const now = this.now();
    const row = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const taken = await pool.take(tx, mapping);
        if (!taken) return null;
        const { count } = await tx.managedRunner.updateMany({
          where: { id: mapping.id, revision: mapping.revision, leaseHolder: this.holder },
          data: {
            resourceOperationId: randomUUID(),
            resourceOperationKind: 'CREATE_PVC',
            resourceOperationState: 'PENDING',
            volumeInitializedAt: now,
            revision: { increment: 1 },
            leaseExpiresAt: this.leaseUntil(now),
          },
        });
        if (count === 0) throw new Superseded();
        return taken;
      },
      loggedRetry(this.log, 'managedRunners.claimPooledVolume'),
    );
    return row ? { mapping: await this.reread(mapping.id), row } : null;
  }

  /**
   * The PV the mapping's claim was bound to, recorded; and when that claim named a pool volume, the pool row settled in
   * the same transaction: BOUND, the volume the mapping's for good, or FAILED if the claim was bound to another PV —
   * whose first instance then initializes it.
   */
  private async recordBacking(mapping: ManagedRunner, backing: { uid: string; handle: string }): Promise<ManagedRunner> {
    const data = { pvUid: backing.uid, volumeHandle: backing.handle };
    const pool = this.volumePool;
    const claimed = pool ? await pool.claimOf(mapping.id) : null;
    if (!pool || !claimed) return this.commit(mapping, data);
    const used = claimed.pvUid === backing.uid && claimed.volumeHandle === backing.handle;
    const now = this.now();
    await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const { count } = await tx.managedRunner.updateMany({
          where: { id: mapping.id, revision: mapping.revision, leaseHolder: this.holder },
          data: { ...data, ...(used ? {} : { volumeInitializedAt: null }), revision: { increment: 1 }, leaseExpiresAt: this.leaseUntil(now) },
        });
        if (count === 0) throw new Superseded();
        await pool.settle(tx, claimed, used);
      },
      loggedRetry(this.log, 'managedRunners.recordBacking'),
    );
    if (!used) this.log.warn(`managed runner ${mapping.id}: its claim was bound to ${backing.uid}, not pool volume ${claimed.id}`);
    return this.reread(mapping.id);
  }

  /** One pass of upkeep of the pool of blank volumes, when there is one: a fill started, those under way gone on with. */
  async replenishVolumePool(): Promise<void> {
    await this.volumePool?.replenish();
  }

  /**
   * The recorded volume and its storage, unchanged: checked on every pass once the instance is being started, and
   * what the backend measured of the volume kept for the runner's heartbeat (`recordVolumeMeasurement`).
   */
  private async verifyStorage(mapping: ManagedRunner): Promise<VerifiedVolume> {
    const { terms } = this.backend;
    const volume = await this.backend.readVolume(mapping);
    if (!volume) throw new ManagedRunnerConflict('PVC_MISSING', `${terms.volume} ${mapping.pvcName} (${mapping.pvcUid}) is gone`);
    const problem = this.backend.volumeProblem(volume, mapping);
    if (problem) throw new ManagedRunnerConflict('PVC_CONFLICT', problem);
    if (!volume.boundTo) throw new ManagedRunnerConflict('PVC_CONFLICT', `the recorded ${terms.volume} is no longer bound`);
    const backing = await this.backend.readBacking(volume);
    if (!backing) throw new ManagedRunnerConflict('PV_CONFLICT', `${terms.backing} ${volume.boundTo} is gone`);
    const backingProblem = this.backend.backingProblem(backing, mapping);
    if (backingProblem) throw new ManagedRunnerConflict('PV_CONFLICT', backingProblem);
    await this.recordVolumeMeasurement(mapping, volume);
    return { volume, backing };
  }

  /**
   * What the backend measured of the recorded volume (Docker: the channel's view, read just now), kept on the
   * mapping for the runner's heartbeat to relay as its storage budget (managed-runner-storage.ts). Written only
   * when the figures differ from the ones kept, under this replica's lease, as a predicate write of its own column
   * that leaves `revision` alone. `measuredAt` is the time this pass read them, after the backend answered, so it
   * is never before the backend took them; the same figures read again keep the time they were first read, so
   * the runner goes on counting the checkouts it has removed since (its lag compensation).
   */
  private async recordVolumeMeasurement(mapping: ManagedRunner, volume: ManagedVolume): Promise<void> {
    const figures = this.backend.volumeMeasurement?.(volume);
    if (!figures) return;
    const kept = readVolumeMeasurement(mapping.volumeMeasurement);
    if (kept && kept.limitBytes === figures.limitBytes && kept.usageBytes === figures.usageBytes) return;
    const measurement: VolumeMeasurement = { ...figures, measuredAt: this.now().toISOString() };
    await this.prisma.managedRunner.updateMany({
      where: { id: mapping.id, leaseHolder: this.holder },
      data: { volumeMeasurement: measurement as unknown as Prisma.InputJsonValue },
    });
  }

  /**
   * FAILED with PVC_MISSING: the recorded volume is looked for again, by name. Once it is there as
   * recorded — its UID, owner and runner, bound to the recorded storage, as a restore by the runbook
   * leaves it — and nothing holds it any more (the restore's own containers have gone), the failure
   * becomes retryable (PVC_RESTORED), and a retry starts the runner on it through the usual checks.
   * Anything else under the name changes nothing but the operator's detail. Nothing is created,
   * adopted or removed here.
   */
  private async volumeBack(mapping: ManagedRunner): Promise<Step> {
    const { terms } = this.backend;
    const recorded = `${terms.volume} ${mapping.pvcName} (${mapping.pvcUid})`;
    let detail: string;
    try {
      const holders = await this.backend.volumeHolders(await this.verifyStorage(mapping));
      if (holders.length === 0) {
        this.log.warn(`managed runner ${mapping.id}: PVC_RESTORED: its recorded ${recorded} is back; it can be retried`);
        await this.commit(mapping, {
          volumeInitializedAt: null,
          lastError: { ...managedRunnerReason('PVC_RESTORED'), detail: `${recorded} is back as recorded` },
        });
        return { done: 'FAILED' };
      }
      detail = `${recorded} is back as recorded, and still held by ${holders.join(', ')}`;
    } catch (error) {
      if (!(error instanceof ManagedRunnerConflict)) throw error;
      detail = error.code === 'PVC_MISSING' ? error.detail : `a ${terms.volume} under its name is not the recorded one: ${error.code}: ${error.detail}`;
    }
    if ((mapping.lastError as { detail?: unknown } | null)?.detail !== detail) {
      this.log.warn(`managed runner ${mapping.id}: PVC_MISSING: ${detail}`);
      await this.commit(mapping, { lastError: { ...managedRunnerReason('PVC_MISSING'), detail } });
    }
    return { done: 'FAILED' };
  }

  /**
   * The bootstrap credential of the mapping's generation (`found`, as just read). A new one carries a fresh credential;
   * once an instance has been started no new credential is ever issued under it here.
   */
  private async ensureCredential(
    mapping: ManagedRunner,
    found: ManagedCredential | null,
  ): Promise<{ mapping: ManagedRunner; credential: ManagedCredential; issued: boolean }> {
    let current = mapping;
    let credential = found;
    if (!credential) {
      if (mapping.podUid) {
        const { terms } = this.backend;
        throw new ManagedRunnerConflict(
          'SECRET_MISSING',
          `${terms.credential} ${this.backend.names(mapping.runnerId).credential} of generation ${mapping.generation} is gone after ${terms.instance} ${mapping.podUid} was started`,
        );
      }
      current = await this.beginOperation(mapping, 'CREATE_SECRET');
      // A VM's immutable bootstrap Secret carries both tokens, for the launcher's config disk.
      const driveToken = this.backend.computeShare(current).kvmSlots
        ? (await issueDriveMountCredential(this.prisma, { ownerId: current.ownerId, runnerId: current.runnerId, generation: current.generation })).token
        : undefined;
      credential = await this.backend.issueCredential(current, generateToken(32), driveToken);
    }
    const problem = this.backend.credentialProblem(credential, current);
    if (problem) throw new ManagedRunnerConflict('SECRET_CONFLICT', problem);
    return { mapping: current, credential, issued: !found };
  }

  /**
   * The drive's mount credential of the mapping's generation, delivered for the mounter before any
   * instance of the generation is created (docs/drive-technical-design.md §4.3, §6.1): the CSI plugin reads
   * it when the kubelet publishes the drive. An older generation's is removed first. Issuing revokes every live mount
   * credential of the runner, this generation's included, so one that was issued and never delivered (a crash, a
   * failed create) holds nothing. `found` is the read `provisioning` made. IN_PLACE when it already was (or where
   * runners receive no drive), DELIVERED once delivered here, PENDING while another one under the name is removed: the
   * caller waits (DRIVE_MOUNT_PENDING). It writes no mapping row.
   */
  private async driveMountInPlace(mapping: ManagedRunner, found: ManagedCredential | null): Promise<'IN_PLACE' | 'DELIVERED' | 'PENDING'> {
    const drive = this.backend.driveMount;
    if (!drive) return 'IN_PLACE';
    const mine = (read: ManagedCredential) => read.ownerId === mapping.ownerId && read.runnerId === mapping.runnerId;
    const current = (read: ManagedCredential) => mine(read) && read.generation === mapping.generation && !!read.token && !read.removing;
    if (this.backend.computeShare(mapping).kvmSlots) {
      // The VM's token lives in the bootstrap Secret. Remove the retired runc delivery if present.
      if (!found) return 'IN_PLACE';
      if (!mine(found)) throw new ManagedRunnerConflict('DRIVE_SECRET_CONFLICT', `${drive.name} names another owner or runner`);
      if (found.removing) return 'PENDING';
      await drive.remove(mapping, found);
      return 'PENDING';
    }
    if (found && current(found)) return 'IN_PLACE';
    if (found && !mine(found)) {
      throw new ManagedRunnerConflict('DRIVE_SECRET_CONFLICT', `${drive.name} names another owner or runner`);
    }
    if (found) {
      if (found.removing) return 'PENDING';
      await drive.remove(mapping, found);
    }
    await revokeDriveMountCredentials(this.prisma, mapping.runnerId, mapping.generation + 1);
    const { token } = await issueDriveMountCredential(this.prisma, { ownerId: mapping.ownerId, runnerId: mapping.runnerId, generation: mapping.generation });
    const delivered = await drive.deliver(mapping, token);
    if (!mine(delivered)) throw new ManagedRunnerConflict('DRIVE_SECRET_CONFLICT', `${drive.name} names another owner or runner`);
    if (current(delivered) && delivered.token === token) return 'DELIVERED';
    // Another one under the name (an older one not gone yet, or one whose credential the issue above revoked):
    // removed, and this generation's delivered on a later pass.
    if (!delivered.removing) await drive.remove(mapping, delivered);
    return 'PENDING';
  }

  /** An instance under the fixed name that is not this generation's is a conflict for an operator.
   *  (One that replaced the recorded instance UID is the single-writer gate's: callers fence first.) */
  private checkInstance(mapping: ManagedRunner, instance: ManagedInstance): void {
    const problem = this.backend.instanceProblem(instance, mapping);
    if (problem) throw new ManagedRunnerConflict('POD_CONFLICT', problem);
  }

  private async recordInstance(mapping: ManagedRunner, instance: ManagedInstance, also: Prisma.ManagedRunnerUpdateManyMutationInput = {}): Promise<ManagedRunner> {
    this.checkInstance(mapping, instance);
    return this.commit(mapping, {
      ...also,
      podName: instance.name,
      podUid: instance.uid,
      nodeName: instance.node,
      ...this.settled(mapping),
    });
  }

  /** The runner row's credential is the bootstrap credential's: its hash, set before any instance exists. */
  private async adoptCredential(mapping: ManagedRunner, credential: ManagedCredential): Promise<ManagedRunner | null> {
    const tokenHash = sha256(credential.token!);
    const runner = await this.prisma.runner.findUnique({ where: { id: mapping.runnerId }, select: { tokenHash: true } });
    if (runner?.tokenHash === tokenHash) return null;
    const now = this.now();
    await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const { count } = await tx.managedRunner.updateMany({
          where: { id: mapping.id, revision: mapping.revision, leaseHolder: this.holder },
          data: { revision: { increment: 1 }, leaseExpiresAt: this.leaseUntil(now), ...this.settled(mapping), ...this.roomMade(mapping) },
        });
        if (count === 0) throw new Superseded();
        await tx.runner.update({ where: { id: mapping.runnerId }, data: { tokenHash } });
      },
      loggedRetry(this.log, 'managedRunners.adoptCredential'),
    );
    return this.reread(mapping.id);
  }

  /**
   * What the runner's heartbeats report, once it heartbeated after `since` and is fresh now; null
   * until then. Never manufactured here. A team's is read for the member it is assigned to: only a login
   * of theirs, or a key of the team's, makes it ready for their sessions.
   */
  private async reportSince(mapping: ManagedRunner, since: Date): Promise<ManagedSupplyRunner | null> {
    const runner = await this.prisma.runner.findUnique({
      where: { id: mapping.runnerId },
      select: { status: true, ...RUNNER_BEATS, engines: true, defaultRemoved: true, capabilities: true, ...RUNNER_LOGINS, owner: { select: { kind: true, name: true } } },
    });
    const beat = runnerLastBeatAt(runner);
    if (!runner || !beat || runner.status === 'OFFLINE' || beat < since) return null;
    if (this.now().getTime() - beat.getTime() > this.profile.lifecycle.heartbeatFreshSeconds * 1000) return null;
    return loginsFor(runner, { ownerId: mapping.ownerId, requestedById: machinePerson({ ...mapping, owner: runner.owner }) });
  }

  // ── row writes ─────────────────────────────────────────────────────────────────────────────

  private leaseUntil(now: Date): Date {
    return new Date(now.getTime() + this.profile.lifecycle.leaseSeconds * 1000);
  }

  /**
   * The machine of a closed account, once the account is purged (users/account-purge.ts): its data volume and the storage
   * behind it deleted, its credentials with it, and its storage share given back (docs/managed-runner-design.md, "Deleting
   * the volume of a closed account"). Null when it is DELETED; otherwise what it still waits for, and the call is made
   * again, by the purge's next hourly pass.
   *
   * Only once its instance is proven stopped: none recorded, no create in flight and no compute share held, which the
   * passes over a disabled owner's mapping bring about. A FAILED one, which those leave alone, is put on that way here.
   * DELETING is recorded before anything is deleted, with the storage the volume names: nothing drives or wakes a mapping
   * in it, the admission guard admits the deletes for no other, and a call that stopped half way goes on from it.
   */
  async deleteForClosedAccount(id: string): Promise<string | null> {
    let mapping = await this.acquireLease(id);
    if (!mapping) return 'another process is working on it, or it is on another host';
    try {
      if (mapping.managementState === 'DELETED') return null;
      if (mapping.managementState !== 'DELETING') {
        const creating = mapping.resourceOperationKind === 'CREATE_POD' && mapping.resourceOperationState === 'PENDING';
        const running = `${this.backend.terms.instance} ${this.backend.names(mapping.runnerId).instance} is not proven stopped`;
        if (mapping.podUid || creating || computeOf(readReservation(mapping.reservation))) {
          if (mapping.managementState === 'FAILED') await this.stopForDisabledOwner(mapping);
          return running;
        }
        if (await this.backend.readInstance(mapping)) return running;
        const volume = await this.backend.readVolume(mapping);
        mapping = await this.commit(mapping, {
          desiredState: 'DELETED',
          managementState: 'DELETING',
          stateEnteredAt: this.now(),
          nextAttemptAt: null,
          resourceOperationId: volume?.boundTo ?? null,
          resourceOperationKind: 'DELETE_PVC',
          resourceOperationState: 'PENDING',
        });
      }
      const waiting = await this.backend.deleteVolume(mapping, mapping.resourceOperationId);
      if (waiting) return waiting;
      const credential = await this.backend.readCredential(mapping);
      if (credential && !credential.removing) await this.backend.removeCredential(mapping, credential);
      const mount = await this.backend.driveMount?.read(mapping);
      if (mount && !mount.removing) await this.backend.driveMount!.remove(mapping, mount);
      await this.commitDeleted(mapping);
      return null;
    } catch (error) {
      if (error instanceof Superseded) return 'its record changed meanwhile';
      throw error;
    } finally {
      await this.releaseLease(id).catch((error: Error) =>
        this.log.warn(`managed runner ${id}: lease not released (it expires on its own): ${error.message}`),
      );
    }
  }

  /** The volume is gone: DELETED, and the storage it held goes back to the pool in the same transaction. */
  private async commitDeleted(mapping: ManagedRunner): Promise<void> {
    const held = readReservation(mapping.reservation);
    const now = this.now();
    await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const { count } = await tx.managedRunner.updateMany({
          where: { id: mapping.id, revision: mapping.revision, leaseHolder: this.holder, managementState: 'DELETING' },
          data: { managementState: 'DELETED', stateEnteredAt: now, deletedAt: now, reservation: Prisma.DbNull, revision: { increment: 1 }, ...this.settled(mapping) },
        });
        if (count === 0) throw new Superseded();
        if (held?.storage) await releaseCapacity(tx, held.pool, null, held.storage);
      },
      loggedRetry(this.log, 'managedRunners.deleteForClosedAccount'),
    );
    this.log.warn(`managed runner ${mapping.id}: its account is purged; volume ${mapping.pvcName} deleted, storage released`);
  }

  /**
   * Take (or keep) the lease of one of this backend's mappings: free, expired, or already `holder`'s — this
   * replica's, or the holder of one administrator's switch (`switchVolume`).
   */
  private async acquireLease(id: string, holder = this.holder): Promise<ManagedRunner | null> {
    const now = this.now();
    const { count } = await this.prisma.managedRunner.updateMany({
      where: { id, ...this.scope, OR: [{ leaseHolder: null }, { leaseHolder: holder }, { leaseExpiresAt: { lte: now } }] },
      data: { leaseHolder: holder, leaseExpiresAt: this.leaseUntil(now) },
    });
    return count === 0 ? null : this.reread(id);
  }

  private async releaseLease(id: string, holder = this.holder): Promise<void> {
    await this.prisma.managedRunner.updateMany({
      where: { id, leaseHolder: holder },
      data: { leaseHolder: null, leaseExpiresAt: null },
    });
  }

  /**
   * Compare-and-set on the revision this pass read, while this replica still holds the lease. With `runnerOffline`
   * or `interruptSessions`, the rows affected by a proven stop change in the same transaction.
   */
  private async commit(mapping: ManagedRunner, data: Prisma.ManagedRunnerUpdateManyMutationInput, opts: CommitOptions = {}): Promise<ManagedRunner> {
    if (opts.runnerOffline || opts.interruptSessions) return this.commitStopped(mapping, data, opts);
    const now = this.now();
    const { count } = await this.prisma.managedRunner.updateMany({
      where: { id: mapping.id, revision: mapping.revision, leaseHolder: this.holder },
      data: { ...data, revision: { increment: 1 }, leaseExpiresAt: this.leaseUntil(now) },
    });
    if (count === 0) throw new Superseded();
    return this.reread(mapping.id);
  }

  /**
   * `commit` of a step that records a proven stop of the instance: the mapping's compare-and-set, then the runner row
   * marked OFFLINE, in one transaction, so no reader sees the stop recorded and the machine still ONLINE. Its next
   * generation's first heartbeat marks it ONLINE again.
   */
  private async commitStopped(mapping: ManagedRunner, data: Prisma.ManagedRunnerUpdateManyMutationInput, opts: CommitOptions): Promise<ManagedRunner> {
    const now = this.now();
    await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const { count } = await tx.managedRunner.updateMany({
          where: { id: mapping.id, revision: mapping.revision, leaseHolder: this.holder },
          data: { ...data, revision: { increment: 1 }, leaseExpiresAt: this.leaseUntil(now) },
        });
        if (count === 0) throw new Superseded();
        if (opts.runnerOffline) {
          await tx.runner.updateMany({ where: { id: mapping.runnerId, status: { not: 'OFFLINE' } }, data: { status: 'OFFLINE' } });
        }
        if (opts.interruptSessions) {
          // Reclaim can retain these open checkouts without starting their turns. Their turns were in flight; the
          // runner was stopped under them (ABANDONED).
          await tx.session.updateMany({
            where: { assignedRunnerId: mapping.runnerId, ...turnStateFilter(['IN_FLIGHT']) },
            data: {
              turnState: 'ABANDONED',
              error: REPEATED_OOM_REASON,
              lastTurnOutcome: 'INTERRUPTED',
              engineTurnActive: false,
              retryAt: null,
              retryClaimedAt: null,
              ...CLEARED_RUNNING_WORK,
            },
          });
        }
      },
      loggedRetry(this.log, 'managedRunners.commitStopped'),
    );
    return this.reread(mapping.id);
  }

  private async reread(id: string): Promise<ManagedRunner> {
    const row = await this.prisma.managedRunner.findUnique({ where: { id } });
    if (!row) throw new Superseded();
    return withCloudMachineTier(this.prisma, row, this.now());
  }

  /**
   * Record the one resource operation in flight before it is sent, so a restart knows it may exist.
   * The kinds keep their first, Kubernetes names for every backend: they are stored, and the admission
   * guard reads CREATE_POD. PVC is the data volume, SECRET the bootstrap credential, POD the instance.
   */
  private beginOperation(
    mapping: ManagedRunner,
    kind: 'CREATE_PVC' | 'CREATE_SECRET' | 'CREATE_POD' | 'DELETE_POD' | 'DELETE_SECRET',
  ): Promise<ManagedRunner> {
    return this.commit(mapping, { resourceOperationId: randomUUID(), resourceOperationKind: kind, resourceOperationState: 'PENDING' });
  }

  /** The in-flight operation, settled by the observation the caller is recording. */
  private settled(mapping: ManagedRunner): Prisma.ManagedRunnerUpdateManyMutationInput {
    return mapping.resourceOperationState === 'PENDING' ? { resourceOperationState: 'COMPLETED' } : {};
  }

  /**
   * Something other than the mapping's own instance holds its volume, so no instance is created on
   * it: the wait the gate makes for a predecessor's volume (VOLUME_STILL_ATTACHED). Nothing is spent
   * and no startup deadline runs; `starting` sets the deadline afresh once the volume is free.
   */
  private async volumeInUse(mapping: ManagedRunner, holders: string, also: Prisma.ManagedRunnerUpdateManyMutationInput = {}): Promise<Step> {
    const waiting = (mapping.lastError as { code?: unknown } | null)?.code === 'VOLUME_IN_USE';
    if (!waiting) {
      this.log.warn(`managed runner ${mapping.id}: VOLUME_IN_USE: ${this.backend.terms.volume} ${mapping.pvcName} is held by ${holders}; nothing is started on it until it is free`);
    }
    if (!waiting || Object.keys(also).length > 0) {
      await this.commit(mapping, { ...also, lastError: this.waitReason(mapping, 'VOLUME_IN_USE', holders), startupDeadlineAt: null });
    }
    return { done: 'WAITING' };
  }

  /**
   * A fresh `imageAgreement` read, every gate's: the live processes that pin another runner image, or null where they
   * agree or there is no gate. A disagreement is timed (`noteSkew`); agreement ends the standing skew.
   */
  private async skewedPeers(): Promise<RunnerImageAgreement['others'] | null> {
    if (!this.imageAgreement) return null;
    const agreement = await this.imageAgreement();
    if (!agreement.agreed) {
      this.noteSkew(agreement.others);
      return agreement.others;
    }
    this.skewSince = null;
    this.skewErrorAt = null;
    return null;
  }

  /**
   * A read found the processes disagreeing. A skew standing for IMAGE_SKEW_ERROR_AFTER_MS is logged as an error, and
   * again every IMAGE_SKEW_ERROR_EVERY_MS: one line for the process, however many mappings and gates meet it.
   */
  private noteSkew(others: RunnerImageAgreement['others']): void {
    const now = this.now();
    this.skewSince ??= now;
    if (now.getTime() - this.skewSince.getTime() < IMAGE_SKEW_ERROR_AFTER_MS) return;
    if (this.skewErrorAt && now.getTime() - this.skewErrorAt.getTime() < IMAGE_SKEW_ERROR_EVERY_MS) return;
    this.skewErrorAt = now;
    this.log.error(`managed runners: RUNNER_IMAGE_SKEW since ${this.skewSince.toISOString()}: live apiserver processes pin other runner images: ${skewPeers(others)}; nothing is created, rolled or updated until they agree`);
  }

  /**
   * Another live apiserver process pins another runner image (`imageAgreement`), so no instance is created: the
   * admission webhook may be answered by that process, under its own pin, and refuse it. The wait a held volume makes
   * (`volumeInUse`): committed only on entering, so the passes that look again bump no revision; nothing spent, no
   * startup deadline running, the retry time left alone. `starting` sets the deadline afresh once they agree.
   */
  private async imageSkew(mapping: ManagedRunner, others: RunnerImageAgreement['others']): Promise<Step> {
    if ((mapping.lastError as { code?: unknown } | null)?.code !== 'RUNNER_IMAGE_SKEW') {
      this.log.warn(`managed runner ${mapping.id}: RUNNER_IMAGE_SKEW: live apiserver processes pin other runner images: ${skewPeers(others)}; nothing is started until they agree`);
      await this.commit(mapping, { lastError: this.waitReason(mapping, 'RUNNER_IMAGE_SKEW'), startupDeadlineAt: null });
    }
    return { done: 'WAITING' };
  }

  /**
   * The backend made nothing because the environment is at a cap on what it holds: the Docker
   * channel's `maxContainers` (CONTAINER_LIMIT), or a namespace ResourceQuota on Kubernetes
   * (KUBERNETES_QUOTA_EXCEEDED), which can refuse the volume, the credential or the instance. The
   * budget is meant to stay below such a cap, so this is something the pool does not count or a cap set
   * below the budget: room comes back by itself when another runner's instance is removed, or when an
   * operator raises the cap. So it waits as it does for a held volume — no attempt spent, no startup
   * deadline running — and asks again after `capacityRetrySeconds`. Once the create goes through, the
   * wait ends (`roomMade`) and the deadline runs from then.
   */
  private async waitForRoom(mapping: ManagedRunner, code: string, detail: string, until = 'once there is room'): Promise<Step> {
    if ((mapping.lastError as { code?: unknown } | null)?.code !== code) {
      this.log.warn(`managed runner ${mapping.id}: ${code}: ${detail}; it is started ${until}`);
    }
    await this.commit(mapping, {
      resourceOperationState: 'COMPLETED',
      lastError: this.waitReason(mapping, code, detail),
      startupDeadlineAt: null,
      nextAttemptAt: new Date(this.now().getTime() + this.profile.lifecycle.capacityRetrySeconds * 1000),
    });
    return { done: 'WAITING' };
  }

  /**
   * A create a wait for room held back has gone through: the wait's reason goes, an automatic
   * restart's own coming back (`restartReason`), and the startup deadline runs from now.
   */
  private roomMade(mapping: ManagedRunner): Prisma.ManagedRunnerUpdateManyMutationInput {
    const code = (mapping.lastError as { code?: unknown } | null)?.code;
    if (typeof code !== 'string' || !ROOM_WAITS.has(code)) return {};
    return {
      lastError: this.restartReason(mapping),
      nextAttemptAt: null,
      startupDeadlineAt: new Date(this.now().getTime() + this.profile.lifecycle.startupDeadlineSeconds * 1000),
    };
  }

  /**
   * The instance is still being made by its host — its image pulled, its containers created — with no error: the
   * runner in it has had no chance to report in, so the startup deadline, which fails a silent runner, is moved on
   * once it has passed instead (production, 2026-11-16: a node pulled a rolled image for 48 minutes against a
   * 30-minute deadline, and both runners rolled onto it were failed while their Pods were still Pending). An error
   * the host reports ends the wait (`preparing` is false then), and the deadline fails it as before.
   */
  private async whilePreparing(mapping: ManagedRunner, instance: ManagedInstance): Promise<Step> {
    const now = this.now();
    if (mapping.startupDeadlineAt && mapping.startupDeadlineAt <= now) {
      this.log.warn(
        `managed runner ${mapping.id}: its ${this.backend.terms.instance} ${instance.uid} of generation ${mapping.generation} is still being made `
          + `(${instance.phase ?? 'phase unknown'}) past its startup deadline ${mapping.startupDeadlineAt.toISOString()}; waiting on it, the deadline moved on`,
      );
      await this.commit(mapping, { startupDeadlineAt: new Date(now.getTime() + this.profile.lifecycle.startupDeadlineSeconds * 1000) });
    }
    return { done: 'WAITING', transientWait: 'AWAITING_RUNNING' };
  }

  /**
   * The instance is on its machine and its direct-attached volume is not mounted (`mounting`), so nothing of it runs.
   *
   *   - The record of this generation's storage daemon is sealed STOPPED, bound to it as the gate requires: its start
   *     failed and was taken back. A generation's daemon starts at most once, so this instance can never run, however
   *     long its host tries again. It is asked to stop; its host's report of that stop then retires the generation
   *     through the gate and starts the next, with an attempt spent and the backoff, as for a crash (`terminated`).
   *   - Otherwise the mount is still being tried, and why it fails is kept on the mapping. A failure its host reports is
   *     no slow image pull (`whilePreparing`): one that outlasts the startup deadline fails the runner under that
   *     reason. The instance stays, and once the cause is gone it starts and is taken up again (`startupResumed`).
   */
  private async whileMounting(mapping: ManagedRunner, instance: ManagedInstance, backing: ManagedVolumeBacking): Promise<Step> {
    const stored = mapping.lastError as { code?: unknown; detail?: unknown } | null;
    const known = stored?.code === 'VOLUME_NOT_MOUNTED' && typeof stored.detail === 'string' ? stored.detail : null;
    const failure = (await this.mountFailure(mapping, instance)) ?? known;
    const holders = await this.backend.storageDaemonHolders?.(mapping, this.predecessorOf(mapping), backing);
    if (holders?.length === 0 && this.backend.stopInstance) {
      const cause = failure ?? 'its storage daemon did not start';
      this.log.warn(
        `managed runner ${mapping.id}: the storage daemon of generation ${mapping.generation} failed to start and its record is sealed: ${cause}; `
          + `stopping its ${this.backend.terms.instance} ${instance.uid}, which can never run`,
      );
      await this.commit(mapping, {
        lastError: { ...volumeReason('POD_RESTARTING_VOLUME_FAILED', cause), detail: `${this.volumeFailureOf(instance)}${cause}` },
      });
      await this.backend.stopInstance(mapping);
      return { done: 'WAITING', transientWait: 'INSTANCE_REMOVING' };
    }
    if (!failure) return this.whilePreparing(mapping, instance);
    if (mapping.startupDeadlineAt && mapping.startupDeadlineAt <= this.now()) {
      const reason = managedRunnerReason('STARTUP_TIMEOUT');
      return this.fail(mapping, { ...reason, message: `The runner did not start before its startup deadline, because its data volume could not be opened. It can be retried. Cause: ${failure}` }, failure);
    }
    if (failure !== known) {
      this.log.warn(`managed runner ${mapping.id}: the data volume of its ${this.backend.terms.instance} ${instance.uid} does not mount: ${failure}`);
      const wait = this.waitReason(mapping, 'VOLUME_NOT_MOUNTED', failure) as Prisma.InputJsonObject;
      await this.commit(mapping, { lastError: { ...wait, ...volumeReason('VOLUME_NOT_MOUNTED', failure) } });
    }
    return { done: 'WAITING', transientWait: 'AWAITING_RUNNING' };
  }

  /**
   * `mountFailure`, or null when it cannot be read: the reason is for people alone, so a manager whose Role does not let
   * it list events goes on without one. Logged once for as long as the error stays the same.
   */
  private async mountFailure(mapping: ManagedRunner, instance: ManagedInstance): Promise<string | null> {
    try {
      const failure = (await this.backend.mountFailure?.(instance)) ?? null;
      this.mountFailureUnread = null;
      return failure;
    } catch (error) {
      const said = (error as Error).message;
      if (said !== this.mountFailureUnread) this.log.warn(`managed runner ${mapping.id}: why its data volume does not mount cannot be read: ${said}`);
      this.mountFailureUnread = said;
      return null;
    }
  }

  /**
   * No machine has had room for the instance for SANDBOX_UNSCHEDULABLE_AFTER_MS (Kubernetes: its Pod Pending and
   * `Unschedulable`, as a sandbox's is queued for, sandbox-queue.ts): its size does not fit the cluster now. It is not
   * a silent runner, so the startup deadline does not fail it; nor is its Pod deleted: the scheduler places it the
   * moment room frees. It waits as for a held volume — no attempt spent, no deadline running — under a reason naming
   * the size, which the owner's status reads as WAITING_CAPACITY (`managedRunnerRoomWait`), and is looked at again
   * after `capacityRetrySeconds`. Once placed, `starting` ends the wait (`roomMade`).
   */
  private async whileUnschedulable(mapping: ManagedRunner, instance: ManagedInstance, unschedulable: { since: Date; detail: string }): Promise<Step> {
    const size = this.builtSize(mapping) ?? this.backend.standardSize?.() ?? null;
    const { since, detail: scheduler } = unschedulable;
    const said = (mapping.lastError as { code?: unknown } | null)?.code === MANAGED_RUNNER_UNSCHEDULABLE;
    if (!said) {
      this.log.warn(
        `managed runner ${mapping.id}: its ${this.backend.terms.instance} ${instance.uid} has been unschedulable since ${since.toISOString()}`
          + `${size ? ` at ${sizeText(size)}` : ''}: ${scheduler}; it waits for room`,
      );
    }
    const restart = this.restartReason(mapping);
    await this.commit(mapping, {
      ...(said
        ? {}
        : {
            lastError: {
              code: MANAGED_RUNNER_UNSCHEDULABLE,
              message: size ? unschedulableMessage(size) : 'No machine in the cluster has room for this runner right now, so it is queued. It starts by itself once room frees up; nothing was removed or resized to make room.',
              retryable: true,
              detail: scheduler,
              ...(size ? { size: { cpuMillis: size.cpuMillis, memoryMiB: size.memoryMiB } } : {}),
              ...(restart === Prisma.DbNull ? {} : { restart: restart as Prisma.InputJsonValue }),
            },
          }),
      startupDeadlineAt: null,
      nextAttemptAt: new Date(this.now().getTime() + this.profile.lifecycle.capacityRetrySeconds * 1000),
    });
    return { done: 'WAITING' };
  }

  /**
   * Wait for the volume to bind and its backing to be readable, with the read that says when it has
   * (`volumeReady`), so the worker drives the mapping on the moment it holds instead of at its next poll.
   */
  private async volumeWait(mapping: ManagedRunner, kind: 'PVC_UNBOUND' | 'PV_UNREADABLE'): Promise<Step> {
    const step = await this.waitWithin(mapping, kind);
    const backend = this.backend;
    if (!('done' in step) || step.done !== 'WAITING' || !backend.volumeReady) return step;
    return { ...step, cleared: () => backend.volumeReady!(mapping) };
  }

  /** Keep waiting, unless the startup deadline has passed. */
  private async waitWithin(mapping: ManagedRunner, transientWait?: TransientWaitKind, resetVolumeInit = false): Promise<Step> {
    if (mapping.startupDeadlineAt && mapping.startupDeadlineAt <= this.now()) {
      return this.fail(
        mapping,
        'STARTUP_TIMEOUT',
        `no fresh heartbeat by ${mapping.startupDeadlineAt.toISOString()}`,
        resetVolumeInit ? { volumeInitializedAt: null } : {},
      );
    }
    return transientWait ? { done: 'WAITING', transientWait } : { done: 'WAITING' };
  }

  /**
   * The instance is up and reporting, with no runtime installed and signed in and no model key of the
   * owner's own it can run: not READY, and not a failure either — it is how every new account starts.
   * Said as MODEL_UNAVAILABLE for as long as it lasts; a runtime signed in or a key added makes the
   * next pass READY, with no retry. The startup deadline, which only a silent instance fails on
   * (STARTUP_TIMEOUT), is moved on once it has passed, so an instance that stops reporting while it
   * waits still fails a deadline later. Idle as long as a READY runner may be, it drains to sleep the
   * same way (`beginDrain`) and gives its compute back, the reason kept; a wake brings it back here.
   */
  private async withoutSupply(mapping: ManagedRunner): Promise<Step> {
    const now = this.now();
    const said = (mapping.lastError as { code?: unknown } | null)?.code === MODEL_UNAVAILABLE;
    const lapsed = !!mapping.startupDeadlineAt && mapping.startupDeadlineAt <= now;
    if (!said || lapsed) {
      mapping = await this.commit(mapping, {
        ...(said ? {} : { lastError: { ...managedRunnerReason(MODEL_UNAVAILABLE) } }),
        ...(lapsed ? { startupDeadlineAt: new Date(now.getTime() + this.profile.lifecycle.startupDeadlineSeconds * 1000) } : {}),
      });
    }
    return (await this.beginDrain(mapping)) ?? { done: 'WAITING' };
  }

  /**
   * FAILED with MODEL_UNAVAILABLE, as a version that failed a runner for want of a login left it: it
   * waits for one now, so it is taken up again exactly as an owner's retry would take it (back to
   * REQUESTED, the same mapping, volume and runner; an instance still running is waited on again).
   * Null for any other failure.
   */
  private async loginWaitResumed(mapping: ManagedRunner): Promise<Step | null> {
    if ((mapping.lastError as { code?: unknown } | null)?.code !== MODEL_UNAVAILABLE || mapping.desiredState !== 'RUNNING') return null;
    this.log.warn(`managed runner ${mapping.id}: FAILED for want of a login; waiting for one instead`);
    return {
      next: await this.commit(mapping, {
        managementState: 'REQUESTED',
        stateEnteredAt: this.now(),
        attempt: 0,
        nextAttemptAt: null,
        startupDeadlineAt: null,
        lastError: Prisma.DbNull,
      }),
    };
  }

  /**
   * FAILED with STARTUP_TIMEOUT, and the instance it timed out on has reported in since: it was slow, not silent (a
   * version before `whilePreparing` failed a Pod whose image was still being pulled). Only the instance recorded for
   * the generation can heartbeat at all — the runner door refuses any other (`managed-runner-instance.ts`) — so a
   * fresh beat after the failure is that one. It goes back to STARTING on the same instance, as an owner's retry
   * would wait on it again; `starting` then checks the instance and its report as on any start. Its compute was kept
   * (a recorded instance keeps it). Still silent, it waits for a retry or its slow retry (`crashRetried`): null, as
   * for any other failure.
   */
  private async startupResumed(mapping: ManagedRunner): Promise<Step | null> {
    if ((mapping.lastError as { code?: unknown } | null)?.code !== 'STARTUP_TIMEOUT' || mapping.desiredState !== 'RUNNING') return null;
    // Strictly after the failure: a beat from before it, however close, is the silence the deadline judged.
    const since = new Date(mapping.stateEnteredAt.getTime() + 1);
    if (!mapping.podUid || !(await this.reportSince(mapping, since))) return null;
    this.log.warn(`managed runner ${mapping.id}: FAILED STARTUP_TIMEOUT, and its ${this.backend.terms.instance} ${mapping.podUid} of generation ${mapping.generation} has reported in since; starting it again`);
    return {
      next: await this.commit(mapping, {
        managementState: 'STARTING',
        stateEnteredAt: since,
        nextAttemptAt: null,
        startupDeadlineAt: new Date(this.now().getTime() + this.profile.lifecycle.startupDeadlineSeconds * 1000),
        lastError: Prisma.DbNull,
      }),
    };
  }

  /**
   * FAILED with `cause`, a code or a reason whose sentence says more. A cause that needs an operator (not retryable) waits for one, with no next try. A retryable
   * one — a crash loop (POD_TERMINATED, POD_OUT_OF_MEMORY), transient errors (RETRY_EXHAUSTED), a startup timeout,
   * anything an owner's retry may cure — has spent its fast attempts and gets its slow retry: `attempt` is at least
   * `maxAttempts` (a failure that spent none of its own spends one here once it is past them), and the next try is
   * slowRetryDelayMs(attempt - maxAttempts) away, so each consecutive failure waits longer, up to 6 h. Nothing is
   * tried before then, nor at all while no work is waiting (`crashRetried`).
   */
  private async fail(
    mapping: ManagedRunner,
    cause: string | ManagedRunnerReason,
    detail: string,
    also: Prisma.ManagedRunnerUpdateManyMutationInput = {},
    opts: CommitOptions = {},
  ): Promise<Step> {
    const reason = typeof cause === 'string' ? managedRunnerReason(cause) : cause;
    const now = this.now();
    const { maxAttempts } = this.profile.lifecycle;
    const spent = typeof also.attempt === 'number' ? also.attempt : (mapping.attempt >= maxAttempts ? mapping.attempt + 1 : maxAttempts);
    const attempt = Math.max(spent, maxAttempts);
    await this.commitReleasingCompute(mapping, {
      ...also,
      ...(reason.retryable ? { attempt } : {}),
      managementState: 'FAILED',
      stateEnteredAt: now,
      nextAttemptAt: reason.retryable ? new Date(now.getTime() + slowRetryDelayMs(attempt - maxAttempts)) : null,
      lastError: { ...reason, detail },
    }, opts);
    return { done: 'FAILED' };
  }

  /** A retryable failure whose slow retry (`fail`) is due, wanted running. */
  private slowRetryDue(mapping: ManagedRunner): boolean {
    return mapping.managementState === 'FAILED' && mapping.desiredState === 'RUNNING'
      && (mapping.lastError as { retryable?: unknown } | null)?.retryable === true
      && mapping.nextAttemptAt !== null && mapping.nextAttemptAt <= this.now();
  }

  /**
   * FAILED, retryable, its slow retry due, and work waiting for the runner (what wakes a sleeping one,
   * managed-runner-work.ts): taken up again as an owner's retry takes it — back to REQUESTED with the same mapping,
   * volume and runner and the stopped instance still recorded, so `requested` replaces it only through the
   * single-writer gate — except that the attempt count stands, and the next failure waits longer. With no work
   * waiting it stays FAILED and due, and the first pass after work arrives takes it up. A disabled owner's is not.
   * Null when no slow retry is due.
   */
  private async crashRetried(mapping: ManagedRunner): Promise<Step | null> {
    if (!this.slowRetryDue(mapping)) return null;
    if (await ownerAccountDisabled(this.prisma, mapping.ownerId)) return { done: 'FAILED' };
    const work = await managedRunnerWaitingWork(this.prisma, mapping.runnerId, wasOutOfMemoryStop(mapping.fencingReceipt), this.now());
    if (work.length === 0) return { done: 'FAILED' };
    const code = (mapping.lastError as { code?: unknown }).code;
    this.log.warn(
      `managed runner ${mapping.id}: FAILED ${String(code)}, its slow retry due and work waiting (${work.join(', ')}); `
        + `trying it again after ${mapping.attempt} attempts in a row`,
    );
    return {
      next: await this.commit(mapping, {
        managementState: 'REQUESTED',
        stateEnteredAt: this.now(),
        nextAttemptAt: null,
        startupDeadlineAt: null,
        lastError: Prisma.DbNull,
      }),
    };
  }

  /**
   * FAILED, or a disabled owner's mapping put to sleep with no instance. Its compute share goes back
   * to the pool in the same transaction when no instance of this generation exists or can exist —
   * none recorded and no instance create in flight, so there is nothing whose stop would have to be
   * proven first. A recorded or possibly created instance keeps it: that one is released only through
   * the stop gate. A retry, or a wake, is admitted again from REQUESTED.
   */
  private async commitReleasingCompute(mapping: ManagedRunner, data: Prisma.ManagedRunnerUpdateManyMutationInput, opts: CommitOptions = {}): Promise<void> {
    const held = readReservation(mapping.reservation);
    const compute = computeOf(held);
    const createInFlight = mapping.resourceOperationKind === 'CREATE_POD' && mapping.resourceOperationState === 'PENDING';
    if (!held || !compute || mapping.podUid || createInFlight) {
      await this.commit(mapping, data, opts);
      return;
    }
    const now = this.now();
    await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const { count } = await tx.managedRunner.updateMany({
          where: { id: mapping.id, revision: mapping.revision, leaseHolder: this.holder, podUid: null },
          data: {
            ...data,
            reservation: { ...held, compute: null } as unknown as Prisma.InputJsonValue,
            revision: { increment: 1 },
            leaseExpiresAt: this.leaseUntil(now),
          },
        });
        if (count === 0) throw new Superseded();
        if (opts.runnerOffline) await tx.runner.updateMany({ where: { id: mapping.runnerId, status: { not: 'OFFLINE' } }, data: { status: 'OFFLINE' } });
        await releaseCapacity(tx, held.pool, compute, null);
      },
      loggedRetry(this.log, 'managedRunners.releaseIdleCompute'),
    );
  }

  /** A transient failure while only looking (OBSERVING_STATES): said in the log, nothing spent or written. */
  private unanswered(mapping: ManagedRunner, error: unknown): Step {
    this.log.warn(`managed runner ${mapping.id}: ${mapping.managementState}, and the ${this.backend.name} backend did not answer: ${(error as Error).message}; looking again next pass`);
    return { done: 'BACKOFF' };
  }

  /**
   * The backend could not be reached at all while the mapping was being provisioned or started:
   * nothing was tried, so nothing is spent. Said as the transient error it is, and tried again after
   * the backoff of the attempt it is on — pass after pass, however long the outage lasts.
   */
  private async unreachable(mapping: ManagedRunner, error: unknown): Promise<Step> {
    const delayMs = this.backoffDelay(Math.max(1, mapping.attempt));
    this.log.warn(
      `managed runner ${mapping.id}: ${mapping.managementState}, and the ${this.backend.name} backend cannot be reached: ${(error as Error).message}; `
        + `nothing spent (attempt ${mapping.attempt} of ${this.profile.lifecycle.maxAttempts}), trying again in ${Math.ceil(delayMs / 1000)} s`,
    );
    await this.commit(mapping, {
      nextAttemptAt: new Date(this.now().getTime() + delayMs),
      lastError: this.waitReason(mapping, 'TRANSIENT'),
    });
    return { done: 'BACKOFF' };
  }

  /** A transient failure spends one attempt; the last one leaves the mapping FAILED, retryable, its slow retry scheduled. */
  private async backoff(mapping: ManagedRunner, error: unknown): Promise<Step> {
    const attempt = mapping.attempt + 1;
    this.log.warn(`managed runner ${mapping.id}: transient failure ${attempt}/${this.profile.lifecycle.maxAttempts}: ${(error as Error).message}`);
    if (attempt >= this.profile.lifecycle.maxAttempts) return this.fail(mapping, 'RETRY_EXHAUSTED', `after ${attempt} attempts`, { attempt });
    await this.commit(mapping, {
      attempt,
      nextAttemptAt: new Date(this.now().getTime() + this.backoffDelay(attempt)),
      lastError: this.waitReason(mapping, 'TRANSIENT'),
    });
    return { done: 'BACKOFF' };
  }

  /** The wait before attempt `attempt`: doubling from the base up to the ceiling. */
  private backoffDelay(attempt: number): number {
    const { backoffBaseSeconds, backoffMaxSeconds } = this.profile.lifecycle;
    const ceiling = Math.min(backoffMaxSeconds, backoffBaseSeconds * 2 ** (attempt - 1)) * 1000;
    // Subtractive jitter, at most half: never longer than the ceiling, never in lockstep.
    return Math.round(ceiling - ceiling * 0.5 * this.random());
  }
}
