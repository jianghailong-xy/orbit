import type { ManagedRunner } from '@prisma/client';

import type { CapacityBudget, ComputeAmounts, StorageAmounts } from './managed-runner-capacity';
import type { FencingReceiptVerdict, ManagedRunnerPredecessor, ObservedStopProof } from './managed-runner-fencing';
import type { ManagedRunnerSized, ManagedRunnerSizeAmounts } from './managed-runner-size';
import type { VolumeFigures } from './managed-runner-storage';

/**
 * Where a managed runner's data volume lives and its instance runs: the one surface between the
 * manager's state machine (managed-runner-manager.ts — admission, provisioning, the single-writer
 * gate, wake, sleep and a disabled owner's runner, none of which knows what runs underneath) and the
 * infrastructure (docs/managed-runner-design.md, "Implementation record: run backends").
 *
 *   kubernetes   KubernetesBackend (kubernetes-backend.ts): a Ceph RBD filesystem PVC, the bootstrap
 *                Secret of each generation, and one bare Pod under a fixed name.
 *   docker       DockerBackend (docker-backend.ts): one host's local named volume, the credential of
 *                each generation and one container under a fixed name, all through the restricted
 *                Docker channel (deploy/managed-runner/docker-channel); the apiserver never holds the
 *                Docker socket.
 *
 * A backend observes and acts; it decides nothing and writes no database row. The manager reads an
 * observation, decides, records what it is about to do on the mapping (a pending resource operation),
 * asks the backend to do it and records the result: so the calls below come one at a time, each
 * between two compare-and-sets of the mapping, never inside a transaction.
 *
 * What every implementation keeps, because the manager's safety rests on it:
 *
 *   - Names. A runner's objects are found by fixed names derived from its UUID alone (`names`); the
 *     mapping's CHECK holds the volume's and the instance's to `mr-data-<uuid>` and `mr-<uuid>`. A
 *     create under such a name meets the same object, never a second one.
 *   - Create once. A create that fails in any way is followed by a read of the same name, and an
 *     object found there is returned: a timed-out create that did commit is adopted, never made
 *     twice. Only when nothing is there is the error passed on.
 *   - Identity. Whatever is found under a name is checked against the mapping before it is used or
 *     recorded (`volumeProblem`, `backingProblem`, `credentialProblem`, `instanceProblem`): another
 *     owner's, runner's, generation's or volume's object is a problem an operator reviews, never
 *     adopted, replaced or deleted. A volume an operator restored under the runner's name is recorded
 *     only by their explicit, verified switch (`readReplacement`, `recordedVolumeHolders`; Kubernetes).
 *   - Retention. No method removes a data volume. A volume belongs to no instance (no owner object,
 *     nothing that cascades) and outlives sleep, replacement, failure and the switch turned off.
 *   - Instance identity. An instance is made for one generation and runs with it, and the backend
 *     gives it a UID it never reuses (Kubernetes: the Pod UID, which the runner reads through the
 *     Downward API). The manager records that UID, and the runner door authorizes only the recorded
 *     generation and UID (managed-runner-instance.ts), so it has to be a canonical UUID.
 *   - Stopping. An instance stops by itself — it accepted a sleep request in its heartbeat, or its
 *     owner's account was disabled and the runner door refuses it (docs/managed-runner-design.md,
 *     "Implementation record: capacity, wake and sleep"). The backend reports that stop:
 *     `ManagedInstance.terminated`, and `stopConfirmed` when the host itself vouches every process
 *     ended, which is half a stop proof; `exit` says how it ended (exit code, out of memory), for
 *     the log and the owner's reason. Only a backend whose host reports every stop it makes may
 *     also stop an instance (`stopInstance`), and the manager asks it for the owner's Update Now of
 *     a busy runner with their word that its turns may be interrupted. Docker is also asked on the
 *     manager's own account (`ownerStopsOnly` absent): for a drain that overran its drain time, or
 *     for an instance of a previous image (`previousImage`) that a link-only server has long stopped
 *     hearing. Kubernetes is asked for the owner's Update Now, and for an instance that never ran
 *     because its volume's storage daemon failed to start (`mounting`): elsewhere nothing is forced
 *     there. A stop asked for is never a proof: the same report and removal are waited for — on
 *     Kubernetes the kubelet's terminal report, which the stop-report finalizer keeps on the deleted
 *     Pod; a deleted Pod on an unreachable node has none and proves nothing.
 *   - Removal by UID. An instance or a credential is removed only by the UID it was observed with,
 *     so a successor under the same name is never removed; and an instance only once its stop is
 *     proven (the manager's gate).
 *   - Release. A volume is released when nothing holds it any more (`volumeHolders` is empty —
 *     Kubernetes: no VolumeAttachment names its PV). The gate needs that before the next generation
 *     starts or compute goes back to the pool, and no instance is created on a volume something
 *     still holds: a host that refuses an instance for that is answered with ManagedVolumeHeld.
 *     A volume its host never attaches (Kubernetes: the VM shape's, served by a storage daemon outside
 *     the Pod) shows no such holder, so for a generation that ran on one the gate asks
 *     `storageDaemonHolders` instead.
 *   - Capacity. The backend names its pool (`location`, which is also where a new mapping's volume
 *     lives) and where its budget comes from (`capacityBudget`): configuration, never usage the
 *     infrastructure reports. A runner's share (`computeShare`, `storageShare`) is what one instance
 *     and one volume reserve. A host that caps its instances says so in that budget, and answers an
 *     instance past the cap with ManagedInstanceLimit.
 *
 * An observation goes back only to the backend that made it, which may read its own fields of it.
 */

/** Every backend a profile may name. `docker` is named and not implemented yet. */
export const MANAGED_RUNNER_BACKENDS = ['kubernetes', 'docker'] as const;
export type ManagedRunnerBackendName = (typeof MANAGED_RUNNER_BACKENDS)[number];

/** The words the manager's operator details and logs use for a backend's objects. Never client copy. */
export interface ManagedRunnerBackendTerms {
  /** The data volume object (Kubernetes: `PVC`). */
  readonly volume: string;
  /** The storage a bound volume names (Kubernetes: `PV`). */
  readonly backing: string;
  /** The bootstrap credential object (Kubernetes: `Secret`). */
  readonly credential: string;
  /** The instance object (Kubernetes: `Pod`). */
  readonly instance: string;
  /** Whose report proves an instance stopped (Kubernetes: `its kubelet's report`). */
  readonly stopReport: string;
}

/** A runner's data volume, as found under its name. */
export interface ManagedVolume {
  /** Its own identity, never reused (Kubernetes: the PVC UID). Recorded as `pvcUid`. */
  readonly uid: string;
  /** The storage it is bound to, by name, or null while it is not bound (Kubernetes: the PV of a Bound claim). */
  readonly boundTo: string | null;
}

/** Where a volume's growth stands (`growVolume`): `from` and `to` in bytes, as the volume asked and is to be. */
export type ManagedVolumeGrowth =
  | { state: 'ready' }
  | { state: 'growing'; asked: boolean; from: number; to: number }
  | { state: 'refused'; from: number; to: number; detail: string };

/** The storage behind a bound volume. */
export interface ManagedVolumeBacking {
  /** Recorded as `pvUid` (Kubernetes: the PV UID). */
  readonly uid: string;
  /** The storage's own handle (Kubernetes: the CSI volume handle). Recorded as `volumeHandle`; no second mapping may record it. */
  readonly handle: string;
}

/** A recorded volume found as recorded: bound, and to the recorded storage. */
export interface VerifiedVolume {
  readonly volume: ManagedVolume;
  readonly backing: ManagedVolumeBacking;
}

/**
 * The volume under a mapping's name, read as the restored volume an operator switches the mapping to
 * (managed-runner-manager.ts, `switchVolume`), not as the recorded one.
 */
export interface ManagedReplacementVolume {
  readonly volume: ManagedVolume;
  /** The storage it is bound to, or null while it is not bound or that storage cannot be read. */
  readonly backing: ManagedVolumeBacking | null;
  /** Its removal was asked and it is not gone yet. */
  readonly removing: boolean;
  /** Why it does not carry the marks every pass checks the mapping's volume for, or its storage is not bound to it; null when it does. */
  readonly problem: string | null;
  /** Why its storage was made for something else before it; null when it was made for this volume. */
  readonly foreign: string | null;
}

/** The bootstrap credential of a generation, as found under its name. */
export interface ManagedCredential {
  /** The owner and runner it says it was issued for. */
  readonly ownerId: string | undefined;
  readonly runnerId: string | undefined;
  /** The generation it says it was issued for, or null when it says none. */
  readonly generation: number | null;
  /** The credential it carries, or null when it carries none. */
  readonly token: string | null;
  /** Its removal was asked and it is not gone yet. */
  readonly removing: boolean;
  /** Under a name the mapping's next instance does not read (Kubernetes, the VM shape's names): to be removed. */
  readonly retired?: true;
}

/**
 * Where the drive's mount credential of a generation is delivered for the mounter, never the instance
 * (docs/drive-technical-design.md §4.3, §6.1): on Kubernetes, Secret `mrf-<runner uuid>` in the files
 * namespace, which the CSI plugin reads when the kubelet publishes the drive.
 */
export interface ManagedDriveMountDelivery {
  /** Its name, for messages. */
  readonly name: string;
  read(mapping: ManagedRunner): Promise<ManagedCredential | null>;
  /** Deliver `token`, the mount credential of the mapping's generation (create once). */
  deliver(mapping: ManagedRunner, token: string): Promise<ManagedCredential>;
  /** Remove an older generation's, by the identity it was read with. */
  remove(mapping: ManagedRunner, credential: ManagedCredential): Promise<void>;
}

/**
 * Which pinned image an owner's instances are made from and measured against (docs/runner-beta-updates-design.md §3):
 * `latest`, the one every instance is made from (Kubernetes: the profile's `runner.image`), or `stable`, the newest
 * stable release's (`runner.stableImage`, the backend's `stableImage`), for an account without Beta updates. Where the
 * backend pins no stable image, both are the one image.
 */
export type ManagedImageChannel = 'latest' | 'stable';

/** A runner's instance, as found under its name. */
export interface ManagedInstance {
  /** The instance itself uses the VM runner Pod shape. */
  readonly vmShape?: true;
  /** Its fixed name. Recorded as `podName`. */
  readonly name: string;
  /** Its own identity, never reused (Kubernetes: the Pod UID). Recorded as `podUid`. */
  readonly uid: string;
  /** The machine it was placed on, or null before it is placed (Kubernetes: the node). Recorded as `nodeName`. */
  readonly node: string | null;
  /** Where it is, in the backend's own word (Kubernetes: the Pod phase): operator details only. */
  readonly phase: string | undefined;
  /** Up, so a runner in it can report in (Kubernetes: phase Running). */
  readonly running: boolean;
  /** Not up yet, and its host is still making it with nothing gone wrong: placed, its image being pulled or its
   *  containers created, no error reported (Kubernetes: Pending on a node, every container waiting as
   *  ContainerCreating or PodInitializing). A pull can outlast the startup deadline; the runner has not had a
   *  chance to report in, so the deadline does not fail it. Absent where the backend makes an instance whole. */
  readonly preparing?: boolean;
  /** Placed, nothing of it running yet, and its direct-attached volume not mounted (Kubernetes: a VM-shaped Pod, Pending
   *  on its node with no sandbox made: the kubelet makes one only once the volumes are mounted). Absent otherwise. */
  readonly mounting?: true;
  /** No machine has had room for it since `since` (Kubernetes: not placed, its `PodScheduled` condition False for the
   *  reason Unschedulable, sandbox-queue.ts `unschedulableSince`), with the scheduler's word for the operator's log.
   *  Absent or null: placed, or not refused. */
  readonly unschedulable?: { readonly since: Date; readonly detail: string } | null;
  /** Finished, never to start again (Kubernetes: Succeeded or Failed). */
  readonly terminated: boolean;
  /** Terminated, and the host itself reported every process of it ended (Kubernetes: the kubelet's
   *  terminal container states, with no sign the control plane declared it on the node's behalf). */
  readonly stopConfirmed: boolean;
  /** Its removal was asked and is under way: it goes without the manager doing more. (A Kubernetes
   *  Pod that has ended and that the manager's stop-report finalizer holds is not being removed: it
   *  waits for `removeInstance`.) */
  readonly removing: boolean;
  /** How it ended, by its host's report: its runner's exit code (null when the host gives none),
   *  whether it was killed at its memory limit, and whether its host evicted it for filling its
   *  temporary storage (`storageFull`, Kubernetes: present only when true), and why in one line by a VM
   *  runner's launcher (`message`, never a secret). Null while it has not ended, or when it never ran. */
  readonly exit: { readonly code: number | null; readonly outOfMemory: boolean; readonly storageFull?: boolean; readonly message?: string } | null;
  /** The image it was made from, when its host says and that is not the one this backend makes instances from
   *  now (Docker: the image ID against the profile's `runner.image`, which an upgrade moves on; Kubernetes: a Pod
   *  container's image against the profile's `runner.image`, or its `runner.stableImage` for the `stable` channel).
   *  Absent otherwise. */
  readonly previousImage?: string;
  /** With `previousImage`: the source commit the image it is made from now was built from (its
   *  `org.opencontainers.image.revision` label; Docker: as the channel reports it, Kubernetes: the profile's
   *  `runner.imageRevision`, or `runner.stableImageRevision`). Absent when the host or profile does not say. */
  readonly currentImageRevision?: string;
  /** The release that image was published for, which its runner reports as its version
   *  (its `org.opencontainers.image.version` label; Docker: as the channel reports it, Kubernetes: the profile's
   *  `runner.imageVersion`, or `runner.stableImageVersion`). Absent for an image built from a checkout, and when the
   *  host or profile does not say. */
  readonly currentImageVersion?: string;
  /** True when this instance was created without the root volume-initialization step (Kubernetes: a Pod built
   *  without the `private-volume-directories` initContainer on an already-initialized volume). Used for
   *  self-healing fallback if startup fails. Absent otherwise. */
  readonly omittedVolumeInit?: boolean;
}

/** A fencing receipt left for an instance, and what reading it concluded. */
export interface ManagedFencingReceipt {
  /** Where it was found (Kubernetes: the ConfigMap's name), for the log. */
  readonly source: string;
  readonly verdict: FencingReceiptVerdict;
}

/** What a failed backend call means for the manager. */
export type ManagedRunnerBackendFailure =
  /**
   * Worth another attempt later, once whatever it may have done has been read back. `unreachable`:
   * no request reached the infrastructure at all — the connection could not be made (Kubernetes: no
   * TLS session with the API server; Docker: no connection to the channel) — so nothing was tried.
   */
  | { readonly retryable: true; readonly unreachable?: true }
  /**
   * A definite refusal: the mapping fails with `code` (a reason the manager's table words). With
   * `waitForRoom`, a cap on what the environment may hold refused a create and nothing was made
   * (Kubernetes: a namespace ResourceQuota): not a failure — the manager waits for room, as it does at
   * the Docker channel's cap on containers (ManagedInstanceLimit).
   */
  | { readonly retryable: false; readonly code: string; readonly detail: string; readonly log: string; readonly waitForRoom?: true };

/**
 * What the infrastructure holds is not what the mapping recorded, or is not safe to use: an operator
 * has to look. Thrown by the manager and by a backend; the mapping fails with `code`, nothing retried.
 */
export class ManagedRunnerConflict extends Error {
  constructor(
    readonly code: string,
    readonly detail: string,
  ) {
    super(detail);
    this.name = 'ManagedRunnerConflict';
  }
}

/**
 * The host refused an instance because something else still refers to its volume (Docker: another
 * container, such as a backup's helper). Not a failure: the manager waits until the volume is free,
 * as it waits for a predecessor's volume to be released, and creates the instance then.
 */
export class ManagedVolumeHeld extends Error {
  constructor(readonly detail: string) {
    super(detail);
    this.name = 'ManagedVolumeHeld';
  }
}

/**
 * The host refused an instance because it makes no more until one of its others is removed (Docker:
 * the channel's `limits.maxContainers`, which counts every container of the instance in any state),
 * and made none. Not a failure: the budget keeps the pool below that cap, so only a container the
 * pool does not count or a cap lowered under running runners gets here, and the manager waits for
 * room as it waits for a held volume.
 */
export class ManagedInstanceLimit extends Error {
  constructor(readonly detail: string) {
    super(detail);
    this.name = 'ManagedInstanceLimit';
  }
}

/**
 * The host refused an instance because its firewall for managed runners is not in force (Docker: the
 * channel's FIREWALL_NOT_ENFORCED, while the managed-runner-firewall service does not report its rules on
 * the host), and made none. Not a failure of the runner: the manager waits, as it waits for room, and
 * makes the instance once the firewall reports them in force again.
 */
export class ManagedFirewallNotEnforced extends Error {
  constructor(readonly detail: string) {
    super(detail);
    this.name = 'ManagedFirewallNotEnforced';
  }
}

export interface ManagedRunnerBackend {
  readonly name: ManagedRunnerBackendName;
  readonly terms: ManagedRunnerBackendTerms;
  /** Where this backend's mappings live: recorded on every new mapping, and the key of its capacity pool. */
  readonly location: { readonly clusterKey: string; readonly namespace: string };
  /**
   * In this process, whether the backend's last word from its host was that it cannot be reached: set by
   * a call that reached nothing, cleared by any answer. Placement skips such a host while another is
   * reachable (managed-runner-placement.ts). Absent on a backend that does not track it (Kubernetes).
   */
  readonly unreachable?: boolean;
  /**
   * While `unreachable` is set, ask the host one cheap question so that a host no mapping calls on is
   * noticed when it comes back: at most once per poll interval, and nothing at all while reachable.
   * Called by the loop for each host of a several-host runtime only. Absent where `unreachable` is.
   */
  recheckReachability?(): Promise<void>;
  /**
   * The image a READY instance of a previous image (`previousImage`) is moved onto once it is idle: drained and woken
   * at once as the next generation (the manager's image roll). Kubernetes: the profile's `runner.image`; Docker: the
   * image new containers are made from (the profile's, or the channel's on a profile that adopts it). Absent on a
   * backend whose instances keep their image until they next sleep, or while that image is not known yet.
   */
  readonly rollImage?: string;
  /**
   * The image a `stable` channel's instances are made from and rolled onto, where the backend pins one besides
   * `rollImage` (Kubernetes: the profile's `runner.stableImage`). Absent: every owner's instances are `rollImage`'s.
   */
  readonly stableImage?: string;
  /** With `stableImage`: the release it was published for (Kubernetes: `runner.stableImageVersion`), where known. */
  readonly stableImageVersion?: string;

  /** The fixed names of one runner's objects, from its UUID alone. */
  names(runnerId: string): { volume: string; instance: string; credential: string };

  // ── capacity ──
  /** The pool's totals: from configuration, or (Docker) derived from the host where it does not say. */
  capacityBudget(): CapacityBudget | Promise<CapacityBudget>;
  /** What one running instance reserves from the pool: one of `mapping`'s size (managed-runner-size.ts), or with no
   *  mapping, one of the profile's. */
  computeShare(mapping?: ManagedRunnerSized): ComputeAmounts;
  /** The size its runners are built at when they have none of their own: the profile's (managed-runner-size.ts
   *  `profileDefaultSize`). Absent on a backend that builds every runner alike, whose runners are never resized. */
  standardSize?(): ManagedRunnerSizeAmounts;
  /**
   * What one data volume reserves from the pool, for as long as it exists: one of `mapping`'s size, or with no mapping,
   * one of the profile's default size (Kubernetes: its cores × `storage.diskGiBPerCore`, managed-runner-size.ts
   * `runnerVolumeBytes`; Docker: `storage.capacity`, whatever the size).
   */
  storageShare(mapping?: ManagedRunnerSized): StorageAmounts;

  // ── the data volume: ensured, read, retained ──
  readVolume(mapping: ManagedRunner): Promise<ManagedVolume | null>;
  /**
   * Create the mapping's volume (create once, see above). `volumeName`: the blank pool volume reserved for it
   * (managed-volume-pool.ts), which the claim names, instead of one provisioned for it; a backend without a pool never
   * receives one.
   */
  createVolume(mapping: ManagedRunner, options?: { volumeName?: string }): Promise<ManagedVolume>;
  /**
   * Before an instance mounts it: the verified volume made at least `bytes`, the size its storage share records (a resize
   * to more cores raised it, managed-runner-capacity.ts `growStorageShare`). `ready` when the storage behind it is that
   * large already; `growing` once a growth was asked for, or while one is under way; `refused`, with what the backend
   * was told, when its host will not grow it, and the instance starts on the volume as it is. Never shrinks. Absent
   * where a volume keeps the size it was made with (Docker: a local volume's limit is set when it is made).
   */
  growVolume?(mapping: ManagedRunner, verified: VerifiedVolume, bytes: number): Promise<ManagedVolumeGrowth>;
  /** Why the volume found under the mapping's name is not its data volume, or null when it is. A recorded UID must match. */
  volumeProblem(volume: ManagedVolume, mapping: ManagedRunner): string | null;
  /** The storage a bound volume names, or null when it is not there (yet). */
  readBacking(volume: ManagedVolume): Promise<ManagedVolumeBacking | null>;
  /**
   * Whether the mapping's volume is bound and its backing can be read: what a PVC_UNBOUND or PV_UNREADABLE wait waits
   * for, as a cheap read the worker repeats between passes so the pass that goes on is started as soon as it holds
   * (managed-runner-worker.ts, "clearance probes"). Reads only; absent where a volume is ready when created.
   */
  volumeReady?(mapping: ManagedRunner): Promise<boolean>;
  /** Why that storage is not the recorded one, or null when it is. */
  backingProblem(backing: ManagedVolumeBacking, mapping: ManagedRunner): string | null;
  /** What still holds a verified volume on a machine (Kubernetes: its VolumeAttachments). Empty: released. */
  volumeHolders(volume: VerifiedVolume): Promise<string[]>;
  /**
   * For a recorded instance whose volume is direct-attached: why the storage daemon that served it is not proven
   * stopped and which operator's receipt would release it, empty once it is (Kubernetes: the `blk.orbit.dev`
   * daemon record of that generation). Null when the
   * instance's volume is attached by its host, and `volumeHolders` says what holds it. `backing` is null when the
   * recorded storage can no longer be found (an operator's switch to a restored volume). Absent: no such volumes.
   */
  storageDaemonHolders?(mapping: ManagedRunner, predecessor: ManagedRunnerPredecessor, backing: ManagedVolumeBacking | null): Promise<string[] | null>;
  /**
   * For an instance whose volume is not mounted yet (`mounting`): why, in its host's latest word (Kubernetes: the Pod's
   * latest FailedMount event for that volume), short, with no address or secret in it. Null when the host has said
   * nothing. Only for people to read: nothing is decided on it. Absent: no such volumes.
   */
  mountFailure?(instance: ManagedInstance): Promise<string | null>;
  /**
   * What the backend last measured of a volume it read: the most it may hold and what it held, which the manager
   * keeps for the runner's heartbeat to relay as its storage budget (managed-runner-storage.ts); null while it has
   * measured nothing. Absent where statfs inside the instance already reports the volume (Kubernetes: the PVC is
   * the filesystem), so nothing is kept.
   */
  volumeMeasurement?(volume: ManagedVolume): VolumeFigures | null;
  /**
   * Delete the volume of a mapping that is DELETING, with the storage behind it, once its owner's closed account is
   * purged (managed-runner-manager.ts `deleteForClosedAccount`), never otherwise. Only the recorded volume, by its UID,
   * and only once nothing holds it. Null when it is gone, storage included; otherwise what is still waited for, and the
   * call is made again. `boundTo`: the storage the volume named before the first call, to be found by once the volume
   * itself has gone.
   */
  deleteVolume(mapping: ManagedRunner, boundTo: string | null): Promise<string | null>;

  // ── an operator's switch to a restored volume: Kubernetes only ──
  /**
   * The volume now under the mapping's name, judged as the restored volume to switch the mapping to; null when
   * nothing is there. Absent where a restored volume keeps its recorded identity (Docker: the runbook's restore
   * gives the volume back its labels, and the manager finds it as recorded), so there is no switch.
   */
  readReplacement?(mapping: ManagedRunner): Promise<ManagedReplacementVolume | null>;
  /**
   * What still holds the mapping's recorded volume on a machine: found by its recorded storage UID and handle, since
   * the volume under its name is now `replacement`. Empty: released.
   */
  recordedVolumeHolders?(mapping: ManagedRunner, replacement: ManagedReplacementVolume): Promise<string[]>;

  // ── the instance credential ──
  /**
   * The credential of the mapping. While no instance is recorded, one left under a name the next instance does not read
   * is answered first, as `retired`, so that it is removed before the generation's is issued.
   */
  readCredential(mapping: ManagedRunner): Promise<ManagedCredential | null>;
  /** Deliver `token`, the credential of the mapping's generation, where its instance reads it (create once). */
  issueCredential(mapping: ManagedRunner, token: string, driveToken?: string): Promise<ManagedCredential>;
  /** Why the credential found under the mapping's name is not its generation's, or null when it is. */
  credentialProblem(credential: ManagedCredential, mapping: ManagedRunner): string | null;
  /** Remove a retired generation's credential, by the identity it was read with. */
  removeCredential(mapping: ManagedRunner, credential: ManagedCredential): Promise<void>;

  /** The drive's mount credential: present only where runner instances receive the drive. */
  readonly driveMount?: ManagedDriveMountDelivery;

  // ── the instance ──
  /** The instance under the mapping's name, its image measured against `channel`'s (default `latest`). */
  readInstance(mapping: ManagedRunner, channel?: ManagedImageChannel): Promise<ManagedInstance | null>;
  /**
   * Prove the backend's single-instance guard is in force before any instance is created (Kubernetes:
   * a dry run of a Pod the admission guard must refuse comes back refused by it). Throws a
   * ManagedRunnerConflict when it is missing or cannot be shown; a transient failure as it came.
   */
  requireInstanceGuard(mapping: ManagedRunner, channel?: ManagedImageChannel): Promise<void>;
  /** Create the one instance of the mapping's generation on its recorded volume (create once), from `channel`'s image. */
  createInstance(mapping: ManagedRunner, channel?: ManagedImageChannel): Promise<ManagedInstance>;
  /** Why the instance found under the mapping's name is not its generation's, or null when it is. */
  instanceProblem(instance: ManagedInstance, mapping: ManagedRunner): string | null;
  /** Remove the recorded instance (`mapping.podUid`), by that UID. Called only once its stop is proven. */
  removeInstance(mapping: ManagedRunner): Promise<void>;
  /**
   * Ask the recorded instance (`mapping.podUid`) to stop: its runner is signalled, given its grace and
   * then killed. Only for a backend whose host reports every stop it makes (Docker: the channel's
   * stop; Kubernetes: the Pod deleted by UID with its termination grace, the kubelet's report kept by
   * the stop-report finalizer). Never a proof: `stopConfirmed` is.
   */
  stopInstance?(mapping: ManagedRunner): Promise<void>;
  /**
   * `stopInstance` is asked only for the owner's Update Now and for an instance that never ran, its storage daemon's
   * start having failed (`mounting`), never on the manager's own account for one that ran (an accepted sleep past its
   * drain time, a disabled owner's drain, a silent instance of a previous image): Kubernetes, where those stop by themselves and nothing is forced. Absent: Docker, asked for all.
   */
  readonly ownerStopsOnly?: true;

  /**
   * Whether `instance`, deleted, is held for a stop report that will never come and may be released at `now`
   * (Kubernetes: its stop-report finalizer on, its containers unable to report, past its deletion stamp by
   * MANAGED_STOP_REPORT_RELEASE_GRACE_SECONDS; `stopReportAbandoned`). The manager's backstop for a mapping it does
   * not otherwise drive (`releaseAbandonedStopReports`). Absent: a backend whose instances nothing holds.
   */
  stopReportAbandoned?(instance: ManagedInstance, now: Date): boolean;

  // ── stop proof ──
  /** The recorded proof of an instance's own stop. The caller has checked `stopConfirmed`. */
  observedStop(predecessor: ManagedRunnerPredecessor, instance: ManagedInstance, now: Date): ObservedStopProof;
  /** The fencing receipt an operator left for the predecessor, read and judged; null when there is none. */
  readFencingReceipt(
    mapping: ManagedRunner,
    predecessor: ManagedRunnerPredecessor,
    backing: ManagedVolumeBacking | null,
    now: Date,
  ): Promise<ManagedFencingReceipt | null>;

  /** What a failure of one of the calls above means; null for an error that is not the backend's. */
  failure(error: unknown): ManagedRunnerBackendFailure | null;
}
