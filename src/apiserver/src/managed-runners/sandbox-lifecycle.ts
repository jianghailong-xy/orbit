import { randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException, ForbiddenException, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type {
  ManagedSandbox,
  ManagedSandboxExecState,
  ManagedSandboxPurgeReason,
  ManagedSandboxQueueCause,
  ManagedSandboxQueueOutcome,
  ManagedSandboxState,
  ManagedSandboxStopReason,
  Prisma,
  PrismaClient,
} from '@prisma/client';

import { limitOf, limitRefusal, PLAN_LIMIT } from '../accounts/billing-limits';
import { billingEnabled, billingLimitsEnforced } from '../accounts/billing-switch';
import { KubeApiError, sandboxPodState, type KubeEvent, type KubeExec, type KubeObjectMeta, type PersistentVolumeClaim, type Pod, type SandboxKubeClient } from './kube-client';
import { MacChannelError, MacChannelUnreachable, macMachineName } from './mac-channel-client';
import { MAC_CONTAINER, MAC_RESET_ANNOTATION, macHasNoRoom, MacHosts } from './mac-sandbox-hosts';
import { MACOS_DISABLED, MACOS_LOCKED, type MacReadiness } from './mac-sandbox-readiness';
import { MACOS_DEFAULT_PROFILE, macosProfiles, macosSandboxSize, type MacosImage } from './macos-sandbox-profile';
import type { ManagedRunnerProfile, ManagedRunnerSandboxProfile } from './managed-runner-profile';
import { coresText, sandboxSizes } from './sandbox-sizes';
import {
  createSandbox,
  inSandboxAccount,
  inSandboxRoom,
  isEphemeralSandbox,
  isSandboxUnkept,
  lockSandboxAccount,
  recycleAtKeptLimit,
  releaseSandboxCompute,
  releaseSandboxDisk,
  sandboxAllowanceHold,
  SANDBOX_KEPT_CAP,
  SANDBOX_UNKEPT_WHERE,
  wakeSandbox,
} from './managed-sandbox-capacity';
import {
  buildSandboxRunPod, buildAndroidSandboxRunPod, buildWindowsSandboxRunPod,
  buildSandboxUnpackPod,
  SANDBOX_APP_LABEL_VALUE,
  SANDBOX_DEPLOYMENT_LABEL,
  SANDBOX_ID_LABEL,
  SANDBOX_INIT,
  SANDBOX_TERMINATION_GRACE_SECONDS,
  sandboxDeploymentId,
  sandboxPvcName,
  sandboxRunPodName,
  sandboxUnpackPodName,
  WINDOWS_CONTAINER,
  WINDOWS_INIT,
} from './managed-sandbox-pods';
import { WINDOWS_DEFAULT_PROFILE, windowsCoresOf, windowsDefaultCores, windowsProfiles, type WindowsCores } from './windows-sandbox-profile';
import { closeSandboxRun, openSandboxRun, recordSandboxEvent, wokenByOwner } from './sandbox-history';
import { supervisorMounts, type SupervisorMount } from './sandbox-mount-records';
import { previewMountWake, type PreviewMountPlace } from './preview-mounts';
import { SandboxPreviews } from './sandbox-preview';
import { LIVE_ROUTE, SESSION_END_SELECT, sessionStopsSandbox } from './sandbox-session-end';
import { deadlineOf, sandboxDeadlines, seedingDeadlineAfterProgress, spokenDuration, type SandboxDeadlines } from './sandbox-deadlines';
import {
  parseImageReference,
  RegistryUnavailable,
  resolvedDefaultImage,
  SandboxImageRefused,
  type ResolvedSandboxImage,
  type SandboxImageResolver,
} from './sandbox-registry';
import type { AndroidRefusal, KvmProfile, SandboxRefusal, WindowsRefusal } from './sandbox-readiness';
import {
  kvmSlotFree,
  noSmaller,
  queuedAheadNoLarger,
  quotaRefused,
  roomQueuedFor,
  SANDBOX_CANNOT_FIT_FAILURE,
  SANDBOX_QUEUE_CANNOT_FIT_AFTER_MS,
  SANDBOX_QUEUE_LEASE_MS,
  SANDBOX_QUEUE_PASS_EVERY_MS,
  sandboxQueueJoined,
  sandboxQueuePosition,
  schedulerMessage,
  unschedulableAt,
  volumeShortfall,
  type SandboxAsk,
  type SandboxRoom,
  type VolumeShortfall,
} from './sandbox-queue';
import { eventClause, quoteKubernetes, readStuckPod, type StuckReasonContext } from './sandbox-stuck-reason';

export { quotaRefused };

/** A claim's storage quantity in whole GiB (`50Gi`, `1Ti`), or null when it is in another unit. */
export function gibOf(quantity: string | undefined): number | null {
  const match = /^(\d+)(Gi|Ti)$/.exec(quantity ?? '');
  if (!match) return null;
  return Number(match[1]) * (match[2] === 'Ti' ? 1024 : 1);
}

/**
 * A sandbox's lifecycle (docs/sandbox-design.md §4.2, §4.3, §4.5, §6), as the manager drives it:
 *
 *   create: RESOLVING → PROVISIONING → UNPACKING → STARTING → SEEDING? → RUNNING ⇄ STOPPING → STOPPED
 *   wake:                                                 STOPPED → WAKING → RUNNING
 *   STOPPED ─(30 days, a delete, or recycled: by a create at the kept limit, or for a volume the quota refused,
 *   §16.13)─▶ PURGED;  any state before RUNNING may go to FAILED (fault) or
 *   CANCELLED (deliberate stop before first run)
 *   PROVISIONING, UNPACKING, STARTING or WAKING ─(the quota has no room)─▶ QUEUED ─(room)─▶ the state it left;
 *   UNPACKING, STARTING or WAKING ─(its Pod Unschedulable for 30 s, S33)─▶ QUEUED, the Pod deleted;
 *   a create or a wake behind an earlier queued request ─▶ QUEUED at the call;
 *   QUEUED ─(cannot fit, §16.4)─▶ FAILED (a create) or STOPPED, NO_CAPACITY (a wake); queued create stopped deliberately ─▶ CANCELLED; there is no time limit (S35)
 *
 *   RESOLVING     the image resolved to a digest; its Env, WorkingDir and compressed size read from the registry, the
 *                 4 GiB ceiling enforced (sandbox-registry.ts); the default image is read from the profile instead,
 *                 which names it by digest with all three
 *   PROVISIONING  the PVC `sandbox-<id>` of `diskGiB`, labelled with the sandbox and the deployment, until it is Bound
 *   UNPACKING     the unpack Pod: only Orbit's copier, under its pinned command, with an ephemeral-storage limit; its
 *                 image pulled within the pull allowance (§4.5)
 *   STARTING      the run Pod of §4.3; `hasRun` is set when its supervisor first accepts commands (its egress proven)
 *   SEEDING       the runner copies the checkout in (T16): `seedProgress` and `seedEnded`; a seed that fails or stalls
 *                 is recorded in `seedFailure` and the sandbox runs on
 *   RUNNING       its run Pod watched: gone or failed under it is LOST, OOMKilled is OUT_OF_MEMORY (T1b)
 *   STOPPING      the run Pod deleted with its 30 s grace; past STOPPING's deadline, with none
 *   STOPPED       the volume kept, its compute given back, its purge date 30 days on
 *   WAKING        compute taken again (managed-sandbox-capacity.ts), the volume's old VolumeAttachment waited out, a
 *                 new run Pod on the same volume
 *   QUEUED        waiting for room (§16): no Pod, a volume only if it had one, its reservation kept so it is not
 *                 recycled while waiting, and no deadline. `queuedFrom` is the state it goes back to, with that state's
 *                 deadline counted afresh, when a queue pass is given the object it waits for (`queuePass`);
 *                 `queueCause` says why it waits: QUOTA, SCHEDULER or BEHIND
 *   PURGED        the PVC deleted, and with it the RBD image (reclaimPolicy Delete); no Pod is ever started for it
 *
 * The rules every step keeps:
 *   - the row is written before any Kubernetes object: each state is committed, naming the object, before the
 *     object is made, and the admission webhook admits a Pod only while its row is in the state that makes it;
 *   - each state has a deadline (sandbox-deadlines.ts, profile values); past it the sandbox is FAILED with the state
 *     and the deadline in `failure`, except SEEDING (the seed fails, the sandbox runs) and STOPPING (no grace). A
 *     state that waited on its Pod quotes Kubernetes' own reason, read when it fails (S34, sandbox-stuck-reason.ts);
 *     QUEUED has no deadline (S35);
 *   - a failure before the first run deletes the volume and gives back its disk; a failure in WAKING keeps it, to be
 *     woken again or purged on its date;
 *   - the namespace's ResourceQuota refusing its volume or a Pod (403, "exceeded quota") puts the sandbox in the queue,
 *     never a wait to that state's deadline and never LOST; so does the scheduler reporting its Pod `Unschedulable`
 *     for 30 seconds (S33, §16.11), the Pod deleted first. It waits there until room frees or it is cancelled (S35):
 *     only a request the quota refuses alone in the namespace twice, 30 s apart, ends as SANDBOX_NO_CAPACITY: a
 *     create is FAILED before its first run, so its volume goes; a wake is STOPPED again with its volume kept (§5,
 *     §16.4). Orbit keeps no total of its own to check first, and reads no node. A volume refused on storage or the
 *     count of claims alone deletes the deployment's oldest stopped sandboxes until it fits, by the refusal's own
 *     figures, and never one that runs, is on its way or is queued (§16.13, `makeRoom`);
 *   - the queue's order is the order of asking, kept by the gate and the skip (sandbox-queue.ts): a sandbox about to
 *     ask for a volume or a Pod joins the queue without asking when an earlier, no larger request waits for the same
 *     kind of room, and only the apiserver holding the pass lease asks for queued sandboxes;
 *   - compute is given back in the transaction that marks a sandbox STOPPED, CANCELLED, FAILED or PURGED, and its
 *     disk in the account's transaction that records its volume's deletion, right after the API server accepted it:
 *     Kubernetes is never called inside a transaction (managed-sandbox-capacity.ts), so a row still holding its disk in
 *     PURGED, CANCELLED, or FAILED before it ran, is one whose volume the next step deletes;
 *   - every write is a compare-and-set on the state it was read in, under the account's lock, so two apiservers, or a
 *     step and a stop, never both move a sandbox; every Kubernetes step is idempotent and is simply taken again;
 *   - a create, each stop, each wake, a failure and a purge write a line of the sandbox's history, and a run is opened
 *     when it is RUNNING or SEEDING and ended when its stop is recorded, in the transaction that moves it
 *     (sandbox-history.ts): the history and the core-hours are of what was committed.
 *
 * A macOS sandbox is a machine on a Mac instead of a Pod (docs/macos-sandbox-plan.md §4): STARTING → SEEDING? → RUNNING
 * → STOPPING → PURGED, with no volume. Its Mac's channel shows the machine as a Pod is shown (mac-sandbox-hosts.ts), so
 * it is watched, stopped and settled as the others are; `podsOf` says where to look. It takes a slot of a Mac
 * (`mac_host`) and nothing of the cluster: with none free it is QUEUED, SCHEDULER, and gives its Mac up.
 *
 * The manager never reads the volume (§4.2): what it knows of the image comes from the registry and is on the row.
 */

/** A stopped sandbox's volume is kept this long after its last stop (S13). */
export const SANDBOX_KEEP_DAYS = 30;
/** A run's TTL when the call names none, and the most one run may be given (§6). */
export const SANDBOX_TTL_DEFAULT_MINUTES = 120;
export const SANDBOX_TTL_MAX_MINUTES = 480;

export const SANDBOX_IMAGE_INVALID = 'SANDBOX_IMAGE_INVALID';
export const SANDBOX_TTL_INVALID = 'SANDBOX_TTL_INVALID';
/** sandbox_extend of a sandbox that is not running (§7.1). */
export const SANDBOX_NOT_RUNNING = 'SANDBOX_NOT_RUNNING';
/** sandbox_extend past 8 hours from the run's start (§6): refused, not clamped. */
export const SANDBOX_TTL_OVER_MAX = 'SANDBOX_TTL_OVER_MAX';
/** A create or a wake while the switch is off (§3): the sweep still stops and purges, nothing starts. */
export const SANDBOXES_OFF = 'SANDBOXES_OFF';

const DAY_MS = 86_400_000;
const GIB = 2 ** 30;
/**
 * A volume purged this recently may still be counted by the namespace's quota, which takes a moment to count a deleted
 * claim out (§16.13): room made for a volume is not made again within it.
 */
export const SANDBOX_ROOM_SETTLE_MS = 30_000;
/** How long the manager waits for the supervisor's `ctl status`; unanswered, it asks again on the next step. */
const STATUS_TIMEOUT_MS = 15_000;

/** How long a step waits for a Mac's reset, which goes on without it: the next step asks again. */
const MAC_RESET_WAIT_MS = 2_000;

/** Before the first run: a failure or cancel here deletes the volume (§6). */
const BEFORE_RUN: readonly ManagedSandboxState[] = ['RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING'];
/** Stop reasons that cancel a sandbox deliberately before its first run, instead of failing it (§6, §16.4). */
const DELIBERATE_STOP_REASONS: ReadonlySet<ManagedSandboxStopReason> = new Set([
  'AGENT',
  'OWNER',
  'ADMIN',
  'SESSION_ENDED',
  'ACCOUNT_DISABLED',
  'SWITCHED_OFF',
  'TURNED_OFF_IN_SETTINGS',
  'PLAN_LIMIT',
  'PLAN_NOT_STARTED',
]);
/** With a run Pod a stop ends. */
const WITH_RUN_POD: readonly ManagedSandboxState[] = ['RUNNING', 'SEEDING', 'WAKING'];
/** The states the worker visits on every pass. */
const ACTIVE: ManagedSandboxState[] = ['RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING', 'SEEDING', 'RUNNING', 'WAKING', 'STOPPING'];
/** An image's pull that waiting longer cannot cure. */
const PULL_NEVER: readonly string[] = ['InvalidImageName', 'ErrImageNeverPull'];

/** States stopped automatically when a `SANDBOX_SMOKE` landing step finishes, fails, or is cancelled (§6.4, §9.4). */
const LANDING_STEP_STOPPABLE_STATES: ManagedSandboxState[] = [
  'RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING', 'SEEDING', 'RUNNING', 'WAKING', 'QUEUED',
];

const LANDING_STEP_TAG_PATTERN = /\[landingStep:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/i;
const MAX_SANDBOX_PURPOSE_CHARS = 200;

/** Tag a sandbox's purpose with its owning `ProjectLandingPlanStep.id` (Agent-First Landing §6.4, §9.4). */
export function tagPurposeWithLandingStep(purpose: string | undefined, landingStepId: string): string {
  const tag = `[landingStep:${landingStepId}]`;
  const clean = (purpose ?? '').replace(LANDING_STEP_TAG_PATTERN, '').replace(/\s+/g, ' ').trim();
  if (!clean) return tag;
  const maxBody = Math.max(0, MAX_SANDBOX_PURPOSE_CHARS - tag.length - 1);
  if (maxBody === 0) return tag.slice(0, MAX_SANDBOX_PURPOSE_CHARS);
  return `${tag} ${clean.slice(0, maxBody)}`.trim();
}

/** Extract the tagged `landingStepId` from a sandbox's purpose, or null when untagged. */
export function extractLandingStepIdFromPurpose(purpose: string | null | undefined): string | null {
  if (!purpose) return null;
  const match = LANDING_STEP_TAG_PATTERN.exec(purpose);
  return match ? match[1] : null;
}

/** What sandbox_create asks for (§7.1), once the route has settled who asks and for which session. */
export interface SandboxCreateRequest {
  kind?: 'LINUX' | 'ANDROID' | 'WINDOWS' | 'MACOS';
  profile?: string;
  accountId: string;
  /** Who started the run, copied onto ManagedSandboxRun.actorId (2433). */
  runActorId?: string | null;
  createdBySessionId: string | null;
  /** Null: the owner's own terminal (S17). */
  runsForSessionId: string | null;
  createdByRunnerId: string | null;
  /** What it is for, checked by the route (sandbox-control.ts): one trimmed line of at most 200 characters. */
  purpose?: string;
  /** Optional `ProjectLandingPlanStep.id` for `SANDBOX_SMOKE` verifier sandboxes (auto-stopped on settle/cancel). */
  landingStepId?: string | null;
  /** Absent: the profile's default image, `orbit-sandbox` (§4.5, §7.1). */
  imageRef?: string;
  /** Its CPU; its memory and its disk follow (sandbox-sizes.ts). */
  cpuMillis?: number;
  /** An older runner's `memoryGiB`: accepted only when it is what the CPU gives (managed-sandbox-capacity.ts). */
  memoryMiB?: number;
  /** An older runner's `diskGiB`: accepted only when it is what the CPU gives (managed-sandbox-capacity.ts). */
  diskGiB?: number;
  ttlMinutes?: number;
  /** `seed: checkout`: STARTING ends in SEEDING. */
  seed?: boolean;
}

/** What sandbox_wake asks for (§7.1): any session of the account, or none (S9, S17), and a new CPU if it needs one. */
export interface SandboxWakeRequest {
  accountId: string;
  sandboxId: string;
  /** Who woke the sandbox for this run, copied onto ManagedSandboxRun.actorId (2433). */
  runActorId?: string | null;
  runsForSessionId: string | null;
  cpuMillis?: number;
  memoryMiB?: number;
  ttlMinutes?: number;
}

type DeadlineState = 'RESOLVING' | 'PROVISIONING' | 'UNPACKING' | 'STARTING' | 'SEEDING' | 'WAKING' | 'STOPPING';

/**
 * What a session is told without asking (§6): its sandbox is RUNNING or FAILED after a create or a wake, it ran out of
 * memory, the cluster had no room to wake it (NO_CAPACITY: STOPPED again, its storage kept), it joined the queue
 * for room after its receipt said RESOLVING or WAKING (QUEUED, §16.5), or it stopped for a reason no one asked for
 * (STOPPED: one of UNREQUESTED_STOPS, with the row's `failure` saying why).
 */
export type SandboxEvent = 'RUNNING' | 'FAILED' | 'OUT_OF_MEMORY' | 'NO_CAPACITY' | 'QUEUED' | 'STOPPED';

/**
 * The stops neither the agent nor the owner asked for, and no notice came before (TTL and IDLE are warned five minutes
 * ahead; SESSION_ENDED and ACCOUNT_DISABLED leave no one to tell): each is told to the session as a STOPPED event.
 * OUT_OF_MEMORY has its own event and words.
 */
export const UNREQUESTED_STOPS: readonly ManagedSandboxStopReason[] = [
  'LOST', 'NETWORK_UNCONFINED', 'SWITCHED_OFF', 'PLAN_LIMIT', 'PLAN_NOT_STARTED',
];

/** What one queue pass did (§16.3): for the log, and what the specs read. */
export interface SandboxQueuePass {
  /**
   * `idle`: nothing is queued. `not-due`: no pass is due, or another apiserver holds the lease. `refused`: this
   * apiserver's readiness refuses for a real reason, so it tried nothing. `no-room`: its canary was refused room, so
   * nothing queued would fit either. `passed`: the queue was read and tried in order.
   */
  outcome: 'idle' | 'not-due' | 'refused' | 'no-room' | 'passed';
  /** The queued sandboxes asked about, in order, and those that left the queue for the state they came from. */
  tried: string[];
  moved: string[];
}

/** The columns a sandbox has only while it is QUEUED, cleared when it leaves the queue. */
const NOT_QUEUED = { queuedFrom: null, queuedAt: null, queueEmptyRefusedAt: null, queueCause: null, allowanceHold: null } as const;

/** What the supervisor's `ctl status` says (T4, serve.go): its state, and every probe target a re-probe reached. */
export interface SupervisorStatus {
  state: string;
  breaches: Array<{ target: string; at?: string }>;
  /** Commands running now, and clients attached to any command (T5): what S12's idle reads. */
  commandsRunning: number;
  attached: number;
  /**
   * Its worktree mounts (docs/sandbox-worktree-mount-plan.md §6.6.2). Neither count above includes one: a mount,
   * attached or not, does not keep a sandbox from idling.
   */
  mounts: SupervisorMount[];
  /** The ports its preview forwarder lets through (sandbox-preview.ts); none on a base image without one. */
  ingressPorts: number[];
  /** When a preview's owner last reached it, signed in: activity for S12's idle. A public visitor's time is not read. */
  ownerIngressAt: Date | null;
  /** The sandbox volume's used and total bytes (statfs), when the supervisor reported them. */
  disk?: { usedBytes: number; totalBytes: number };
}

/**
 * What the lifecycle asks of runtime readiness (sandbox-readiness.ts). Only `refusal` is required: the rest is the
 * canary's part in the queue (§16.6), which a readiness without a canary leaves out.
 */
export interface SandboxLifecycleReadiness {
  androidCanaryPending?(profile: 'api36-phone' | 'api36-tablet'): boolean;
  androidWaitingForRoom?(profile: 'api36-phone' | 'api36-tablet'): boolean;
  androidRefusal?(profile?: string): Promise<AndroidRefusal | null>;
  windowsCanaryPending?(profile: 'win11-dev'): boolean;
  windowsWaitingForRoom?(profile: 'win11-dev'): boolean;
  windowsRefusal?(profile?: string): Promise<WindowsRefusal | null>;
  macos?: Pick<MacReadiness, 'refusal' | 'waitingForRoom' | 'proven' | 'refreshConsoleLocks' | 'hasUnlockedMacBesides'>;
  afterQueuePass?(gating: KvmProfile[]): Promise<void>;
  refusal(): Promise<SandboxRefusal | null>;
  waitingForRoom?(): boolean;
  canaryIsDueForQueue?(): boolean;
  startCanary?(): Promise<void>;
  canaryRun?(): Promise<void> | undefined;
}

export class SandboxLifecycle {
  readonly deploymentId: string;
  readonly deadlines: SandboxDeadlines;
  /** The profile's sandbox section: its sizes, deadlines and the rest. */
  readonly sandbox: ManagedRunnerSandboxProfile;
  /**
   * Where this deployment's Cloud runners run, as their mappings record it: a mount's direct path is offered only to a
   * runner mapped there, and lets in one runner Pod of that namespace (sandbox-mount-direct.ts).
   */
  readonly runners: { readonly clusterKey: string; readonly namespace: string };
  private readonly now: () => Date;
  private readonly log: Pick<Logger, 'log' | 'warn' | 'error'>;
  /** What each sandbox last waited on, said in its failure if its deadline passes. In memory: a hint, never a fact. */
  private readonly waiting = new Map<string, string>();
  /** Told when a sandbox wants a step now: a create, a wake, a stop. The worker sets it. */
  onChange: (sandboxId: string) => void = () => undefined;
  /** Told when a sandbox became RUNNING or FAILED, ran out of memory, or stopped unasked: the sweep tells its session (§6). */
  onEvent: (row: ManagedSandbox, event: SandboxEvent) => void = () => undefined;
  /** Told a runner whose list of previews' mounts changed, to be asked for a beat now (preview-mounts.ts). The module sets it. */
  onPreviewMounts: (runnerId: string) => void = () => undefined;
  /** Told a runner that a listed preview is in the first three minutes of waiting for its files, to wake it if asleep. */
  onPreviewMountDemand: (runnerId: string) => void = () => undefined;
  /**
   * The events whose session could not be told, by sandbox, the newest only: the sweep tries each again (§6). In memory:
   * an apiserver that ends takes them with it.
   */
  readonly untold = new Map<string, { event: SandboxEvent; since: Date }>();
  /** Off: the switch is off (§3), and no create or wake is accepted; stops and purges go on. */
  readonly enabled: boolean;
  /** The sandboxes' preview routes: exposed again on each run, and deleted with their sandbox. */
  readonly previews: SandboxPreviews;
  /** The Macs of `sandbox.macos`; the exec relay (sandbox-exec.ts) and the sweep reach a macOS sandbox through them too. */
  readonly macs: MacHosts;
  private readonly readiness?: SandboxLifecycleReadiness;
  /** The most sandboxes one account keeps (§5); a create at it recycles the oldest stopped one. */
  private readonly keptLimit: number;
  /** Who this lifecycle is on the queue's pass lease (§16.3): one per apiserver process. */
  private readonly passId = randomUUID();

  constructor(
    private readonly prisma: PrismaClient,
    /** The sandbox namespace's client; the exec relay (sandbox-exec.ts) opens its `pods/exec` through it too. */
    readonly kube: SandboxKubeClient,
    private readonly profile: ManagedRunnerProfile,
    private readonly images: SandboxImageResolver,
    options: {
      now?: () => Date;
      log?: Pick<Logger, 'log' | 'warn' | 'error'>;
      /** False while the switch is off. Default true. */
      enabled?: boolean;
      /** Runtime readiness (sandbox-readiness.ts): a create or a wake is refused while it gives a refusal. */
      readiness?: SandboxLifecycleReadiness;
      /** The Macs, shared with readiness. Absent, made from the profile. */
      macs?: MacHosts;
      /** The kept limit, for a spec that reaches it with a few sandboxes. Default 1000 (SANDBOX_KEPT_CAP). */
      keptLimit?: number;
      /** The preview switch (managed-runner-preview-gate.ts). Default false. */
      previewsEnabled?: boolean;
    } = {},
  ) {
    if (!profile.sandbox) throw new Error('the managed runner profile has no sandbox section');
    this.sandbox = profile.sandbox;
    this.runners = { clusterKey: profile.clusterKey, namespace: profile.kubernetes.namespace };
    this.deploymentId = sandboxDeploymentId(profile);
    this.deadlines = sandboxDeadlines(profile.sandbox);
    this.now = options.now ?? (() => new Date());
    this.log = options.log ?? new Logger('Sandboxes');
    this.enabled = options.enabled ?? true;
    this.readiness = options.readiness;
    this.macs = options.macs ?? new MacHosts(profile.sandbox.macos);
    this.macs.onAnswer = (sandboxId) => this.onChange(sandboxId);
    this.keptLimit = options.keptLimit ?? SANDBOX_KEPT_CAP;
    this.previews = new SandboxPreviews(prisma, kube, this.deploymentId, this.sandbox, options.previewsEnabled ?? false, this.log, () => this.now());
    this.previews.sandboxesEnabled = this.enabled;
    this.previews.onExposed = (sandboxId) => void this.previewMountChanged(sandboxId);
  }

  // ---- the calls -------------------------------------------------------------------------------------------------

  /**
   * sandbox_create: the row, RESOLVING and holding its reservation, before anything else exists (§5, §6). Returns at
   * once; the worker takes it from there. At the kept limit the account's oldest stopped sandbox was recycled in the
   * same transaction (§5), and its volume is deleted here, as a delete's is.
   */
  async create(request: SandboxCreateRequest): Promise<ManagedSandbox> {
    const android = request.kind === 'ANDROID';
    const windows = request.kind === 'WINDOWS';
    const macos = request.kind === 'MACOS';
    let macosImage: MacosImage | undefined;
    let windowsCores: WindowsCores | undefined;
    let imageRef = request.imageRef ?? this.sandbox.defaultImage.image;
    let noRoom: boolean;
    const profile = request.profile ?? (windows ? WINDOWS_DEFAULT_PROFILE : macos ? MACOS_DEFAULT_PROFILE : 'api36-phone');
    if (macos) {
      ({ image: macosImage, noRoom } = await this.macosGate(request, profile));
      imageRef = macosImage.image;
    } else if (windows) {
      ({ imageRef, noRoom, cores: windowsCores } = await this.windowsGate(request, profile));
    } else if (android) {
      if (request.seed) throw new BadRequestException({ code: 'SANDBOX_ANDROID_ACTION_UNSUPPORTED', operation: 'seed', message: 'Checkout seeding requires a Linux sandbox. Install the APK with adb.' });
      if ([request.imageRef, request.cpuMillis, request.memoryMiB, request.diskGiB].some(value => value !== undefined)) {
        throw new BadRequestException({ code: 'ANDROID_PROFILE_FIXED', message: 'The Android profile fixes the image and size.' });
      }
      if (!this.enabled) throw new NotFoundException({ code: SANDBOXES_OFF, message: 'This Orbit server has no sandboxes.' });
      const refusal = this.readiness?.androidRefusal ? await this.readiness.androidRefusal(request.profile)
        : { code: 'ANDROID_SANDBOX_DISABLED', message: 'Android sandboxes are disabled.' };
      if (refusal?.code === 'ANDROID_SANDBOX_DISABLED') throw new ForbiddenException(refusal);
      if (refusal?.code === 'ANDROID_PROFILE_UNKNOWN') throw new BadRequestException(refusal);
      if (refusal) throw new ServiceUnavailableException(refusal);
      if (!this.sandbox.android?.enabled || (profile !== 'api36-phone' && profile !== 'api36-tablet')) throw new BadRequestException('Unavailable Android profile.');
      imageRef = this.sandbox.android.profiles[profile].image;
      noRoom = this.readiness?.androidWaitingForRoom?.(profile) ?? false;
    } else {
      if (request.profile !== undefined) throw new BadRequestException('Only Android, Windows and macOS creates accept a profile.');
      noRoom = (await this.mayStart()).noRoom;
    }
    try {
      parseImageReference(imageRef);
    } catch (error) {
      if (error instanceof SandboxImageRefused) throw new BadRequestException({ code: SANDBOX_IMAGE_INVALID, message: error.message });
      throw error;
    }
    const ttlMinutes = checkedTtl(request.ttlMinutes);
    const id = randomUUID();
    const now = this.now();
    const purpose = request.landingStepId
      ? tagPurposeWithLandingStep(request.purpose, request.landingStepId)
      : request.purpose;
    const { created: row, recycled } = await createSandbox(this.prisma, {
      id,
      accountId: request.accountId,
      runActorId: request.runActorId,
      createdBySessionId: request.createdBySessionId,
      runsForSessionId: request.runsForSessionId,
      createdByRunnerId: request.createdByRunnerId,
      deploymentId: this.deploymentId,
      purpose,
      imageRef,
      ...(android && { kind: 'ANDROID', androidProfile: profile, imageDigest: imageRef.split('@')[1], podName: sandboxRunPodName(id) }),
      ...(windows && { kind: 'WINDOWS', windowsProfile: profile, imageDigest: imageRef.split('@')[1], podName: sandboxRunPodName(id) }),
      ...(macosImage && { kind: 'MACOS', macosProfile: profile, macosSize: macosSandboxSize(macosImage), imageDigest: imageRef.split('@')[1], podName: macMachineName(id) }),
      pvcName: android || windows || macos ? null : sandboxPvcName(id),
      stateDeadlineAt: deadlineOf(this.deadlines, android || windows || macos ? 'STARTING' : 'RESOLVING', now),
      seedRequested: request.seed === true,
      ttlMinutes,
      cpuMillis: windowsCores ? windowsCores * 1000 : request.cpuMillis,
      memoryMiB: request.memoryMiB,
      diskGiB: request.diskGiB,
      at: now,
      queue: { noRoom },
    }, sandboxSizes(this.sandbox), this.keptLimit);
    if (recycled) await this.dropRecycled(recycled);
    this.onChange(row.id);
    return row;
  }

  /**
   * A Windows create's gate (docs/windows-sandbox-design.md §5, §8): refused by the Windows gate alone, in its order,
   * and never by Linux or Android readiness. Passed, its image is the profile's, pinned by digest, and it is queued at
   * the call (BEHIND) while that profile's canary waits for room. A seed is accepted.
   */
  private async windowsGate(request: SandboxCreateRequest, profile: string): Promise<{ imageRef: string; noRoom: boolean; cores: WindowsCores }> {
    if ([request.imageRef, request.memoryMiB, request.diskGiB].some(value => value !== undefined)) {
      throw new BadRequestException({ code: 'WINDOWS_PROFILE_FIXED', message: "A Windows sandbox's image comes from its profile, and its memory follows cpu." });
    }
    if (!this.enabled) throw new NotFoundException({ code: SANDBOXES_OFF, message: 'This Orbit server has no sandboxes.' });
    const refusal = this.readiness?.windowsRefusal ? await this.readiness.windowsRefusal(request.profile)
      : { code: 'WINDOWS_SANDBOX_DISABLED' as const, message: 'Windows sandboxes are turned off on this deployment.' };
    if (refusal?.code === 'WINDOWS_SANDBOX_DISABLED') throw new ForbiddenException(refusal);
    if (refusal?.code === 'WINDOWS_PROFILE_UNKNOWN') throw new BadRequestException(refusal);
    const name = windowsProfiles.find(known => known === profile);
    const config = this.sandbox.windows;
    const cores = request.cpuMillis === undefined && config?.enabled && name ? windowsDefaultCores(config.profiles[name]) : windowsCoresOf(request.cpuMillis);
    if (config?.enabled && name && (!cores || !config.profiles[name].cores.includes(cores))) {
      throw new BadRequestException({ code: 'WINDOWS_SIZE_UNKNOWN', message: `A Windows sandbox has ${config.profiles[name].cores.join(' or ')} cores.` });
    }
    if (refusal) throw new ServiceUnavailableException(refusal);
    if (!config?.enabled || !name || !cores) throw new BadRequestException({ code: 'WINDOWS_PROFILE_UNKNOWN', message: 'The Windows profile is win11-dev.' });
    return { imageRef: config.profiles[name].image, cores, noRoom: this.readiness?.windowsWaitingForRoom?.(name) ?? false };
  }

  /**
   * A macOS create's gate (docs/macos-sandbox-plan.md §4), read from the Macs' readiness alone. Whether macOS is on and
   * the profile is known is said to anyone; what state the Macs are in, only to the owner, whose account alone may have
   * a macOS sandbox. Passed, it is queued at the call (BEHIND) while the only canary that can prove a Mac waits for a slot.
   */
  private async macosGate(request: SandboxCreateRequest, profile: string): Promise<{ image: MacosImage; noRoom: boolean }> {
    if ([request.imageRef, request.cpuMillis, request.memoryMiB, request.diskGiB].some(value => value !== undefined)) {
      throw new BadRequestException({ code: 'MACOS_PROFILE_FIXED', message: "A macOS sandbox's image and size come from its profile." });
    }
    if (!this.enabled) throw new NotFoundException({ code: SANDBOXES_OFF, message: 'This Orbit server has no sandboxes.' });
    const readiness = this.readiness?.macos;
    const refusal = readiness ? await readiness.refusal(request.profile) : MACOS_DISABLED;
    if (refusal?.code === 'MACOS_SANDBOX_DISABLED') throw new ForbiddenException(refusal);
    if (refusal?.code === 'MACOS_PROFILE_UNKNOWN') throw new BadRequestException(refusal);
    if (refusal?.code === 'MACOS_PROFILE_INVALID') throw new ServiceUnavailableException(refusal);
    if (!this.mayRunMacos(request.accountId)) throw new ForbiddenException({ code: 'MACOS_OWNER_ONLY', message: MACOS_OWNER_ONLY });
    if (refusal) throw new ServiceUnavailableException(refusal);
    const name = macosProfiles.find(known => known === profile);
    const config = this.sandbox.macos;
    if (!config?.enabled || !name) throw new ForbiddenException(MACOS_DISABLED);
    return { image: config.profiles[name], noRoom: await readiness!.waitingForRoom() };
  }

  /** Whether this account is the one macOS sandboxes are for. */
  private mayRunMacos(accountId: string): boolean {
    return this.sandbox.macos?.enabled === true && this.sandbox.macos.ownerAccountId === accountId;
  }

  /**
   * sandbox_wake: compute again, at the size it asks for, and WAKING; the worker starts the run Pod. Like a create, it
   * is QUEUED at the call instead when it may not pass an earlier queued request, or the canary waits for room (§16.1).
   */
  async wake(request: SandboxWakeRequest): Promise<ManagedSandbox> {
    const device = await this.prisma.managedSandbox.findFirst({ where: { id: request.sandboxId, accountId: request.accountId, deploymentId: this.deploymentId, kind: { in: ['ANDROID', 'WINDOWS', 'MACOS'] } }, select: { kind: true } });
    if (device?.kind === 'ANDROID') throw new BadRequestException({ code: 'SANDBOX_ANDROID_ACTION_UNSUPPORTED', operation: 'wake', message: 'Android devices are discarded on stop. Create a new Android sandbox.' });
    if (device?.kind === 'WINDOWS') throw new BadRequestException({ code: 'SANDBOX_WINDOWS_ACTION_UNSUPPORTED', operation: 'wake', message: 'Windows sandboxes are discarded on stop. Create a new Windows sandbox.' });
    if (device?.kind === 'MACOS') throw new BadRequestException({ code: 'SANDBOX_MACOS_ACTION_UNSUPPORTED', operation: 'wake', message: 'macOS sandboxes are discarded on stop. Create a new macOS sandbox.' });
    const { noRoom } = await this.mayStart();
    const now = this.now();
    const row = await wakeSandbox(this.prisma, {
      accountId: request.accountId,
      sandboxId: request.sandboxId,
      runActorId: request.runActorId,
      runsForSessionId: request.runsForSessionId,
      stateDeadlineAt: deadlineOf(this.deadlines, 'WAKING', now),
      cpuMillis: request.cpuMillis,
      memoryMiB: request.memoryMiB,
      ttlMinutes: checkedTtl(request.ttlMinutes),
      at: now,
      queue: { noRoom },
    }, sandboxSizes(this.sandbox));
    this.onChange(row.id);
    void this.previewMountChanged(row.id);
    return row;
  }

  /** Where the previews that want their session's files are listed (preview-mounts.ts). */
  get previewMounts(): PreviewMountPlace {
    return { deploymentId: this.deploymentId, on: this.enabled && this.previews.on };
  }

  /**
   * This sandbox's preview may be listed anew, or wait anew: its runner is asked for a beat now rather than at its next
   * one, and woken if asleep while a wait is in its first three minutes. Nothing depends on it, so a failure is logged
   * and the next beat or demand sweep brings it.
   */
  async previewMountChanged(sandboxId: string): Promise<void> {
    try {
      const wake = await previewMountWake(this.prisma, this.previewMounts, sandboxId, this.now());
      if (wake) {
        if (wake.wakeRunner) this.onPreviewMountDemand(wake.runnerId);
        this.onPreviewMounts(wake.runnerId);
      }
    } catch (error) {
      this.log.warn(`sandbox ${sandboxId}: its runner was not asked for a beat about its preview's files: ${(error as Error).message}`);
    }
  }

  /**
   * A standing mount reported in for this sandbox: tell its runner its wait is over, and start or restart a preview
   * route that the report's transaction set to Starting. If this process dies first, the next sweep starts it.
   */
  async previewMountReported(sandboxId: string): Promise<void> {
    await Promise.all([
      this.previewMountChanged(sandboxId),
      this.previews.startReady(sandboxId),
    ]);
  }

  /**
   * A stop, for `reason` (§6): a sandbox with a run Pod is STOPPING, and STOPPED once the Pod is gone, its volume kept.
   * One that never ran is CANCELLED for a deliberate stop (AGENT, OWNER, ADMIN, SESSION_ENDED, ACCOUNT_DISABLED,
   * SWITCHED_OFF, TURNED_OFF_IN_SETTINGS) with nothing kept, or FAILED for a fault reason. A queued one is taken out
   * of the queue the same two ways (§16.4): a queued wake stops with its volume kept; a queued create is CANCELLED (or
   * FAILED on a fault) with nothing kept. Anything else is left as it is.
   */
  async stop(accountId: string, sandboxId: string, reason: ManagedSandboxStopReason): Promise<ManagedSandbox> {
    const now = this.now();
    const row = await inSandboxAccount(this.prisma, accountId, async (tx) => {
      const found = await tx.managedSandbox.findFirst({ where: { id: sandboxId, accountId, deploymentId: this.deploymentId } });
      if (!found) throw new NotFoundException('sandbox not found');
      if (WITH_RUN_POD.includes(found.state) || (isEphemeralSandbox(found.kind) && (['QUEUED', 'STARTING'].includes(found.state) || (found.state === 'STOPPING' && !found.stopReason)))) {
        await this.stopIn(tx, found, reason, now);
      } else if (BEFORE_RUN.includes(found.state) || (found.state === 'QUEUED' && found.queuedFrom !== 'WAKING')) {
        if (DELIBERATE_STOP_REASONS.has(reason)) {
          await this.cancelIn(tx, found, reason, now);
        } else {
          await this.failIn(tx, found, `${found.state}: stopped (${reason}) before it first ran.`, now);
        }
      } else if (found.state === 'QUEUED') {
        await this.stopIn(tx, found, reason, now);
      }
      return tx.managedSandbox.findFirstOrThrow({ where: { id: found.id } });
    });
    if (row.state === 'CANCELLED' || row.state === 'FAILED') this.waiting.delete(row.id);
    this.onChange(row.id);
    return row;
  }

  /**
   * Auto-stop every active or queued sandbox tagged with `landingStepId` (or created/run by its
   * `LANDING_VERIFIER` session(s)) on step completion, failure, or cancellation
   * (docs/design/agent-first-landing.md §6.4, §7.2, §9.4).
   */
  async stopForLandingStep(
    accountId: string,
    landingStepId: string,
    verifierSessionIds: readonly string[] = [],
  ): Promise<string[]> {
    const tag = `[landingStep:${landingStepId}]`;
    const sessionIds = [...new Set(verifierSessionIds.filter((id) => id.trim() !== ''))];
    const rows = await this.prisma.managedSandbox.findMany({
      where: {
        accountId,
        deploymentId: this.deploymentId,
        state: { in: LANDING_STEP_STOPPABLE_STATES },
        OR: [
          { purpose: { contains: tag } },
          ...(sessionIds.length > 0
            ? [{ runsForSessionId: { in: sessionIds } }, { createdBySessionId: { in: sessionIds } }]
            : []),
        ],
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    const stopped: string[] = [];
    for (const { id } of rows) {
      try {
        await this.stop(accountId, id, 'SESSION_ENDED');
        stopped.push(id);
      } catch (error) {
        if (error instanceof NotFoundException) continue;
        throw error;
      }
    }
    return stopped;
  }

  /** A queued sandbox's position (§16.5): the queued requests of the deployment asked for earlier, plus one. */
  queuePosition(row: Pick<ManagedSandbox, 'id' | 'deploymentId' | 'requestedAt'> & Partial<Pick<ManagedSandbox, 'kind'>>): Promise<number> {
    return sandboxQueuePosition(this.prisma, row);
  }

  /**
   * sandbox_extend (§7.1): `minutes` more for the running sandbox's TTL, refused past 8 hours from this run's start
   * (§6), not clamped. The one place that rule lives: the control routes (sandbox-control.ts) call it. The row with its
   * new stop time.
   */
  async extend(accountId: string, sandboxId: string, minutes: number): Promise<ManagedSandbox> {
    if (!Number.isInteger(minutes) || minutes < 1) {
      throw new BadRequestException({ code: SANDBOX_TTL_INVALID, message: `An extension is a whole number of minutes, at least 1; ${String(minutes)} was asked for.` });
    }
    return inSandboxAccount(this.prisma, accountId, async (tx) => {
      const found = await tx.managedSandbox.findFirst({ where: { id: sandboxId, accountId, deploymentId: this.deploymentId } });
      if (!found) throw new NotFoundException('sandbox not found');
      if ((found.state !== 'RUNNING' && found.state !== 'SEEDING') || !found.stopsAt || !found.runStartedAt) {
        throw new ConflictException({ code: SANDBOX_NOT_RUNNING, message: 'Only a running sandbox can be extended.', state: found.state });
      }
      const latest = new Date(found.runStartedAt.getTime() + SANDBOX_TTL_MAX_MINUTES * 60_000);
      const stopsAt = new Date(found.stopsAt.getTime() + minutes * 60_000);
      if (stopsAt > latest) {
        throw new ConflictException({
          code: SANDBOX_TTL_OVER_MAX,
          message: `A run lasts at most ${SANDBOX_TTL_MAX_MINUTES / 60} hours from its start. This one can be extended until ${latest.toISOString()}.`,
          latest: latest.toISOString(),
        });
      }
      const limit = billingEnabled() ? await limitOf(tx, {
        accountId, asked: 'MORE_TIME', cpu: found.cpu, sandboxId: found.id, runActorId: found.runActorId, at: this.now(),
      }) : null;
      if (limit) throw limitRefusal(limit, 'This sandbox got no more time', `It still stops at ${found.stopsAt.toISOString()}.`);
      await this.move(tx, found, { stopsAt, ttlMinutes: found.ttlMinutes + minutes });
      return tx.managedSandbox.findFirstOrThrow({ where: { id: found.id } });
    });
  }

  /**
   * What the sweep found about a sandbox, written only if it is still in the state the sweep read: when it was last
   * active (S12), or when its supervisor reached a probe target (NETWORK_UNCONFINED). Whether it was written.
   */
  async note(row: Pick<ManagedSandbox, 'id' | 'accountId' | 'state'>, data: { lastActiveAt?: Date; networkBreachAt?: Date; diskUsedBytes?: bigint; diskMeasuredAt?: Date; failure?: string }): Promise<boolean> {
    return inSandboxAccount(this.prisma, row.accountId, (tx) => this.move(tx, row, data));
  }

  /** sandbox_delete (§7.1): stops it if it runs, and deletes its storage at once. No Pod is started to do it. */
  async delete(accountId: string, sandboxId: string, reason: 'AGENT' | 'OWNER' | 'ACCOUNT_DELETED'): Promise<ManagedSandbox> {
    return this.purge(accountId, sandboxId, reason, this.now());
  }

  /**
   * The account is being deleted (§6): every sandbox of this deployment it has is deleted, ACCOUNT_DELETED, and one
   * already purged keeps its reason; whatever Pod or volume any of them still names goes. A step is taken after each
   * delete, which clears the name of a Pod that has gone. What is still there is the caller's to see
   * (sandbox-account-deletion.ts).
   */
  async deleteAccount(accountId: string): Promise<void> {
    const rows = await this.prisma.managedSandbox.findMany({
      where: { accountId, deploymentId: this.deploymentId, OR: [{ state: { not: 'PURGED' } }, { reservedDiskGiB: { gt: 0 } }, { podName: { not: null } }] },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    for (const { id } of rows) {
      await this.delete(accountId, id, 'ACCOUNT_DELETED');
      await this.advance(id);
    }
  }

  /**
   * Every kept sandbox of this deployment 30 days after its last stop (S13): its volume deleted as it lies, with no
   * Pod started. `now` is the clock the purge dates are read against. The ids purged.
   */
  async purgeExpired(now = this.now()): Promise<string[]> {
    const due = await this.prisma.managedSandbox.findMany({
      where: {
        deploymentId: this.deploymentId,
        purgeAt: { lte: now },
        reservedDiskGiB: { gt: 0 },
        OR: [{ state: 'STOPPED' }, { state: 'FAILED', hasRun: true }],
      },
      orderBy: { purgeAt: 'asc' },
      take: 50,
      select: { id: true, accountId: true },
    });
    const purged: string[] = [];
    for (const { id, accountId } of due) {
      try {
        if ((await this.purge(accountId, id, 'EXPIRED', now)).state === 'PURGED') purged.push(id);
      } catch (error) {
        this.log.error(`sandbox ${id}: the purge failed and is tried again: ${(error as Error).message}`);
      }
    }
    return purged;
  }

  /** A byte of the seed arrived (T16): SEEDING's stall deadline starts again, never past its cap. */
  async seedProgress(accountId: string, sandboxId: string): Promise<void> {
    const row = await this.prisma.managedSandbox.findFirst({ where: { id: sandboxId, accountId, deploymentId: this.deploymentId } });
    if (row?.state !== 'SEEDING' || !row.runStartedAt) return;
    await this.transition(row, { stateDeadlineAt: seedingDeadlineAfterProgress(this.deadlines, row.runStartedAt, this.now()) });
  }

  /** The seed is in, or failed with `failure` (T16): RUNNING either way, the failure recorded (§6). */
  async seedEnded(accountId: string, sandboxId: string, failure: string | null): Promise<ManagedSandbox> {
    const row = await this.prisma.managedSandbox.findFirst({ where: { id: sandboxId, accountId, deploymentId: this.deploymentId } });
    if (!row) throw new NotFoundException('sandbox not found');
    if (row.state === 'SEEDING') await this.endSeed(row, failure);
    return this.prisma.managedSandbox.findFirstOrThrow({ where: { id: row.id } });
  }

  /** The sandboxes of this deployment with something for the worker to do, oldest first. */
  async due(limit: number): Promise<string[]> {
    const rows = await this.prisma.managedSandbox.findMany({
      where: {
        deploymentId: this.deploymentId,
        OR: [
          { state: { in: ACTIVE } },
          // A Pod of a cancelled, failed or purged sandbox still to delete, or a volume still to delete.
          { state: { in: ['FAILED', 'CANCELLED', 'PURGED'] }, podName: { not: null } },
          { ...SANDBOX_UNKEPT_WHERE, reservedDiskGiB: { gt: 0 } },
        ],
      },
      orderBy: { createdAt: 'asc' },
      take: limit,
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  // ---- one step --------------------------------------------------------------------------------------------------

  /**
   * One step of one sandbox: what its state asks for, given what the registry and Kubernetes say now. Idempotent, and
   * safe beside any other step of any apiserver. True while it is on its way somewhere and wants the next step soon.
   */
  async advance(sandboxId: string): Promise<boolean> {
    const row = await this.prisma.managedSandbox.findFirst({ where: { id: sandboxId, deploymentId: this.deploymentId } });
    if (!row) return false;
    const now = this.now();
    // A queued sandbox has no step of its own (S35): the queue pass moves it, and a cancel takes it out.
    if (row.state === 'QUEUED') return false;
    if (row.stateDeadlineAt && now >= row.stateDeadlineAt) {
      if (BEFORE_RUN.includes(row.state) || row.state === 'WAKING') {
        await this.fail(row, await this.deadlineFailure(row));
        return true;
      }
      if (row.state === 'SEEDING') {
        await this.endSeed(row, this.seedTimeout(row, now));
        return true;
      }
    }
    switch (row.state) {
      case 'RESOLVING':
        return this.resolve(row);
      case 'PROVISIONING':
        return this.provision(row);
      case 'UNPACKING':
        return this.unpack(row, now);
      case 'STARTING':
      case 'WAKING':
        return this.start(row);
      case 'SEEDING':
      case 'RUNNING':
        return this.watch(row);
      case 'STOPPING':
        if (isEphemeralSandbox(row.kind) && row.stopReason === null) return this.finishReset(row, now);
        return this.finishStop(row, now);
      case 'CANCELLED':
      case 'FAILED':
      case 'PURGED':
        return this.settle(row);
      default:
        return false;
    }
  }

  /**
   * RESOLVING: what the image is, from its registry, before anything is made for it (§4.5). The default image is the
   * profile's, digest and description both, and no registry is asked about it: it lives in the deployment's own
   * registry, where an agent's reference is never resolved.
   */
  private async resolve(row: ManagedSandbox): Promise<boolean> {
    let image: ResolvedSandboxImage;
    try {
      image = row.imageRef === this.sandbox.defaultImage.image
        ? resolvedDefaultImage(this.sandbox.defaultImage)
        : await beforeDeadline(this.images.resolve(row.imageRef), row.stateDeadlineAt, this.now());
    } catch (error) {
      if (error instanceof SandboxImageRefused) {
        await this.fail(row, `RESOLVING: ${error.message}`);
      } else {
        this.waiting.set(row.id, `asking the registry (${(error as Error).message})`);
      }
      return true;
    }
    await this.transition(row, {
      state: 'PROVISIONING',
      imageDigest: image.digest,
      imageEnv: image.env,
      imageWorkingDir: image.workingDir,
      imageVolumes: image.volumes ?? [],
      imageSizeBytes: BigInt(image.sizeBytes),
      stateDeadlineAt: deadlineOf(this.deadlines, 'PROVISIONING', this.now()),
    });
    return true;
  }

  /** PROVISIONING: the sandbox's volume, made once and waited for until it is Bound (§4.2). */
  private async provision(row: ManagedSandbox): Promise<boolean> {
    if (!row.pvcName) return false;
    let claim = await this.kube.persistentVolumeClaims.get(row.pvcName);
    if (!claim) {
      if (await this.gated(row, 'volume')) {
        await this.enqueue(row, { cause: 'BEHIND' });
        return false;
      }
      try {
        claim = await this.kube.persistentVolumeClaims.create(this.claimOf(row));
      } catch (error) {
        if (!quotaRefused(error) && !(error instanceof KubeApiError && error.status === 409)) throw error;
        // Made by another apiserver's step of this row in the meantime, it is there under its name, whichever the
        // answer was; a quota refusal with no claim there is one for want of room.
        claim = await this.kube.persistentVolumeClaims.get(row.pvcName);
        if (!claim && quotaRefused(error)) {
          await this.refusedRoom(row, `its volume ${row.pvcName}`, error, false);
          await this.makeRoom(row, error);
          return false;
        }
      }
      if (!claim) return true;
    }
    if (!this.ours(claim.metadata, row)) {
      await this.fail(row, `PROVISIONING: a volume named ${row.pvcName} is there, and it is not this sandbox's.`);
      return true;
    }
    const phase = claim.status?.phase;
    if (phase === 'Lost') {
      await this.fail(row, `PROVISIONING: its volume ${row.pvcName} is Lost.`);
      return true;
    }
    if (phase !== 'Bound') {
      this.waiting.set(row.id, `waiting for its volume to be bound (${phase ?? 'no phase yet'})`);
      return true;
    }
    await this.transition(row, {
      state: 'UNPACKING',
      podName: sandboxUnpackPodName(row.id),
      stateDeadlineAt: deadlineOf(this.deadlines, 'UNPACKING', this.now(), { imageBytes: row.imageSizeBytes }),
    });
    return true;
  }

  /** UNPACKING: the unpack Pod copies the image onto the volume, running only Orbit's copier (§4.3). */
  private async unpack(row: ManagedSandbox, now: Date): Promise<boolean> {
    const pod = (await this.kube.pods.get(sandboxUnpackPodName(row.id))) ?? (await this.createPod(row, buildSandboxUnpackPod(row, this.sandbox)));
    if (!pod) return true;
    // §16.11: no node has had room for it for 30 seconds, which is no room. Its deadline is always later.
    if (unschedulableAt(pod, now)) {
      await this.requeueUnschedulable(row, pod);
      return false;
    }
    const phase = pod.status?.phase;
    if (phase === 'Succeeded') {
      // The copier renames the copy into place only when it is whole. The run Pod mounts the volume next.
      await this.transition(row, { state: 'STARTING', podName: sandboxRunPodName(row.id), stateDeadlineAt: deadlineOf(this.deadlines, 'STARTING', now) });
      await this.deletePod(pod, 0);
      return true;
    }
    if (phase === 'Failed') {
      await this.fail(row, `UNPACKING: ${podFailure(pod, 'the unpack Pod')} The sandbox's disk is ${row.diskGiB} GiB.`);
      return true;
    }
    const image = pod.status?.containerStatuses?.find((c) => c.name === 'unpack')?.state;
    if (!image?.running && !image?.terminated) {
      const waiting = image?.waiting;
      // Both endings quote Kubernetes' own reason, read now (§16.12): "pulling its image" only when its event says so.
      if (waiting?.reason && PULL_NEVER.includes(waiting.reason)) {
        await this.fail(row, `UNPACKING: its image cannot be pulled (${await this.podClause(row, pod)}).`);
        return true;
      }
      // §4.5's ceiling on the pull itself, measured on the unpack Pod: from its init container's end.
      const initEnded = pod.status?.initContainerStatuses?.[0]?.state?.terminated?.finishedAt;
      const pullMs = this.deadlines.unpacking.pullSeconds * 1000;
      if (initEnded && now.getTime() - Date.parse(initEnded) > pullMs) {
        await this.fail(row, `UNPACKING: its image was not pulled within ${spokenDuration(pullMs)} (${await this.podClause(row, pod)}).`);
        return true;
      }
      this.waiting.set(row.id, `waiting for its unpack Pod (${describePod(pod)})`);
      return true;
    }
    this.waiting.set(row.id, 'copying its image onto the volume');
    return true;
  }

  /**
   * STARTING and WAKING: the run Pod of §4.3 on the volume, and the end of the state when its supervisor first
   * accepts commands, its egress proven (§4.3 step 2). A wake first waits out the volume's previous attachment (§4.2).
   */
  private runPod(row: ManagedSandbox): Pod {
    if (row.kind === 'WINDOWS') return buildWindowsSandboxRunPod(row, this.sandbox);
    return row.kind === 'ANDROID' ? buildAndroidSandboxRunPod(row, this.sandbox) : buildSandboxRunPod(row, this.sandbox);
  }

  /** Where the row's run Pod is: the cluster, or, for a macOS sandbox, its Mac, which shows its machine as one. */
  private podsOf(row: Pick<ManagedSandbox, 'kind' | 'macHost'>): Pick<SandboxKubeClient['pods'], 'get' | 'delete'> {
    return row.kind === 'MACOS' ? this.macs.machinesOn(row.macHost) : this.kube.pods;
  }

  private runNameOf(row: Pick<ManagedSandbox, 'id' | 'kind'>): string {
    return row.kind === 'MACOS' ? macMachineName(row.id) : sandboxRunPodName(row.id);
  }

  private async start(row: ManagedSandbox): Promise<boolean> {
    if (row.kind === 'MACOS') return this.startMac(row);
    // The unpack Pod is done with the volume before the run Pod mounts it.
    const unpackPod = isEphemeralSandbox(row.kind) ? null : await this.kube.pods.get(sandboxUnpackPodName(row.id));
    if (unpackPod) {
      await this.deletePod(unpackPod, 0);
      this.waiting.set(row.id, 'waiting for the unpack Pod to go');
      return true;
    }
    const runName = sandboxRunPodName(row.id);
    const expected = this.runPod(row);
    let pod = await this.kube.pods.get(runName);
    if (pod && (pod.metadata.deletionTimestamp || !sameResources(pod, expected))) {
      // A run Pod of an earlier run, going or of another size: not this run's.
      await this.deletePod(pod, 0);
      this.waiting.set(row.id, 'waiting for an earlier run Pod to go');
      return true;
    }
    if (!pod) {
      if (row.state === 'WAKING') {
        const held = await this.attachmentsOf(row);
        if (held === null) {
          await this.fail(row, `WAKING: its volume ${row.pvcName} is gone.`);
          return true;
        }
        if (held.length > 0) {
          this.waiting.set(row.id, `waiting for its volume's previous attachment to go (${held.join(', ')})`);
          return true;
        }
        if ((await this.growVolume(row)) === 'refused') return false;
        if (row.podName !== runName && !(await this.transition(row, { podName: runName }))) return true;
      }
      pod = await this.createPod(row, expected);
      if (!pod) return true;
    }
    // §16.11, as for the unpack Pod.
    if (unschedulableAt(pod, this.now())) {
      await this.requeueUnschedulable(row, pod);
      return false;
    }
    return this.runsOrEnded(row, pod);
  }

  /**
   * STARTING of a macOS sandbox: a Mac with a free slot chosen and written on the row, then its machine asked for. The
   * create is answered once the machine is proven, so the steps meanwhile read it by name. A Mac that turns out to have
   * no room gives the sandbox back to the queue; when every Mac is locked the sandbox fails with CONSOLE_LOCKED. Any
   * other refusal is the machine's own failure, and only that answer carries its reason.
   */
  private async startMac(row: ManagedSandbox): Promise<boolean> {
    // The owner named by the profile may have changed since the create.
    if (!this.mayRunMacos(row.accountId)) {
      await this.fail(row, `STARTING: ${this.sandbox.macos?.enabled ? MACOS_OWNER_ONLY : MACOS_DISABLED.message}`);
      return true;
    }
    const name = this.runNameOf(row);
    let machine = await this.podsOf(row).get(name);
    if (!machine) {
      let refusal = this.macs.takeRefusal(row.id);
      if (!refusal) {
        let macHost = row.macHost;
        if (macHost === null) {
          if (await this.gated(row, 'compute')) {
            await this.enqueue(row, { cause: 'BEHIND' });
            return false;
          }
          macHost = await this.freeMac(row);
          if (macHost === null) {
            if (await this.readiness?.macos?.refreshConsoleLocks()) {
              await this.fail(row, `STARTING: CONSOLE_LOCKED: ${MACOS_LOCKED}`);
              return true;
            }
            if (await this.enqueue(row, { cause: 'SCHEDULER' })) this.log.warn(`sandbox ${row.id}: no Mac has a free slot; it is queued for room`);
            return false;
          }
          const chosen = macHost;
          // Another apiserver may have chosen a Mac for it since: that choice stands.
          if (!(await inSandboxAccount(this.prisma, row.accountId, (tx) => this.move(tx, row, { macHost: chosen }, { macHost: null })))) return true;
        }
        row = { ...row, macHost };
        refusal = await this.macs.create(macHost, row.id, row.macosProfile ?? MACOS_DEFAULT_PROFILE);
      }
      if (refusal instanceof MacChannelError && refusal.code === 'CONSOLE_LOCKED') {
        await this.readiness?.macos?.refreshConsoleLocks();
        const refusedOn = row.macHost;
        if (refusedOn !== null && this.readiness?.macos?.hasUnlockedMacBesides(refusedOn)) {
          if (!(await inSandboxAccount(this.prisma, row.accountId, (tx) => this.move(tx, row, { macHost: null }, { macHost: refusedOn })))) return true;
          row = { ...row, macHost: null };
          if (await this.enqueue(row, { cause: 'SCHEDULER' })) this.log.warn(`sandbox ${row.id}: the Mac ${refusedOn} refused a locked create; it is queued for another Mac`);
          return false;
        }
        await this.fail(row, `STARTING: CONSOLE_LOCKED: ${MACOS_LOCKED}`);
        return true;
      }
      if (refusal && macHasNoRoom(refusal)) {
        if (await this.enqueue(row, { cause: 'SCHEDULER' })) this.log.warn(`sandbox ${row.id}: the Mac ${row.macHost} has no room for it, and it is queued: ${refusal.message}`);
        return false;
      }
      if (refusal instanceof MacChannelUnreachable) {
        // It may be making the machine: the next step looks, and asks again if there is none.
        this.waiting.set(row.id, `waiting for the Mac ${row.macHost} (${refusal.message})`);
        return true;
      }
      if (refusal) {
        if (refusal instanceof MacChannelError && refusal.code === 'NETWORK_UNCONFINED') await this.note(row, { networkBreachAt: this.now() });
        await this.fail(row, `STARTING: ${refusal.message.replace(/([^.])$/, '$1.')}`);
        return true;
      }
      machine = await this.podsOf(row).get(name);
    }
    if (!machine || sandboxPodState(machine).state === 'PENDING') {
      this.waiting.set(row.id, `waiting for the Mac ${row.macHost} to restore its machine and prove its network`);
      return true;
    }
    return this.runsOrEnded(row, machine);
  }

  /** A Mac that may run this sandbox now and has a slot no other sandbox was given; null when there is none. */
  private async freeMac(row: ManagedSandbox, except: string | null = null): Promise<string | null> {
    const profile = macosProfiles.find((known) => known === row.macosProfile);
    if (!profile) return null;
    for (const host of await this.readiness?.macos?.proven() ?? []) {
      if (except !== null && host === except) continue;
      const promised = await this.prisma.managedSandbox.findMany({
        where: { deploymentId: this.deploymentId, kind: 'MACOS', macHost: host, state: 'STARTING', id: { not: row.id } },
        select: { id: true },
      });
      try {
        if (await this.macs.free(host, profile, promised.map(({ id }) => id)) > 0) return host;
      } catch (error) {
        this.log.warn(`sandbox ${row.id}: the Mac ${host} could not be asked for a slot: ${(error as Error).message}`);
      }
    }
    return null;
  }

  /**
   * The end of STARTING and WAKING, for a run Pod that is there: FAILED when it ended, and RUNNING, or SEEDING, once its
   * supervisor accepts commands.
   */
  private async runsOrEnded(row: ManagedSandbox, pod: Pod): Promise<boolean> {
    const runName = this.runNameOf(row);
    const seen = sandboxPodState(pod);
    if (seen.state === 'ENDED') {
      // Before its first readiness a machine fails with its supervisor's reason (docs/windows-sandbox-design.md §6).
      const detail = isMachine(row.kind) ? machineFailure(pod, row.kind) : podFailure(pod, "the sandbox's supervisor");
      const breach = isMachine(row.kind) ? machineReason(pod) === 'NETWORK_UNCONFINED' : row.kind === 'ANDROID' && detail.includes('NETWORK_UNCONFINED');
      if (breach) await this.note(row, { networkBreachAt: this.now() });
      await this.fail(row, `${row.state}: ${detail}`);
      return true;
    }
    if (seen.state !== 'RUNNING') {
      this.waiting.set(row.id, `waiting for its run Pod (${describePod(pod)})`);
      return true;
    }
    const status = await this.supervisorState(row);
    if (status !== 'confined') {
      this.waiting.set(row.id, `waiting for its supervisor to accept commands (${status})`);
      return true;
    }
    if (isEphemeralSandbox(row.kind) && (!pod.metadata.uid || (await this.podsOf(row).get(runName))?.metadata.uid !== pod.metadata.uid)) return true;
    const now = this.now();
    const seeding = row.state === 'STARTING' && row.seedRequested;
    const moved = await inSandboxAccount(this.prisma, row.accountId, async (tx) => {
      const started = await this.move(tx, row, {
        state: seeding ? 'SEEDING' : 'RUNNING',
        hasRun: true,
        runStartedAt: now,
        // Each run counts its idle time from its own start, not from the last run's activity (S12).
        lastActiveAt: now,
        stopsAt: new Date(now.getTime() + row.ttlMinutes * 60_000),
        stateDeadlineAt: seeding ? deadlineOf(this.deadlines, 'SEEDING', now) : null,
      });
      // The run its core-hours are metered from, at the size this run asked for: nothing is counted for a wait (§16.1).
      if (started) await openSandboxRun(tx, row.id, row.cpu, now, row.runActorId);
      // A request that waited for room has run: its waiting is over, and this is how long it was in all.
      if (started && row.queuedMs > 0) await recordSandboxEvent(tx, { sandboxId: row.id, kind: 'QUEUE_ENDED', queueOutcome: 'STARTED', waitedMs: row.queuedMs, at: now });
      return started;
    });
    if (moved) this.waiting.delete(row.id);
    if (moved && !seeding) {
      await this.previews.restore(row.id);
      await this.tell(row.id, 'RUNNING');
    }
    return seeding;
  }

  /**
   * RUNNING and SEEDING: its run Pod gone or failed under it is LOST, killed at its memory limit OUT_OF_MEMORY (§6). A
   * Pod whose node has stopped reporting for NODE_LOST_AFTER_MS is LOST too, whether or not Kubernetes evicts it (it
   * does not when every node is down), so it is not billed on to its stop time.
   */
  private async watch(row: ManagedSandbox): Promise<boolean> {
    const pod = await this.podsOf(row).get(this.runNameOf(row));
    const seen = sandboxPodState(pod);
    const lostAt = pod && (seen.state === 'RUNNING' || seen.state === 'UNKNOWN') ? nodeLostAt(pod) : null;
    const nodeLost = lostAt !== null && this.now().getTime() - lostAt.getTime() >= NODE_LOST_AFTER_MS;
    if (!nodeLost && (seen.state === 'RUNNING' || seen.state === 'PENDING' || seen.state === 'UNKNOWN')) return row.state === 'SEEDING';
    // T1b: at its memory limit the cgroup's OOM kill takes gVisor's sentry, and every process with it; the volume is
    // intact. The kubelet says so as the container's OOMKilled termination, and nothing else is taken for it.
    // A Windows or macOS machine that was ready records its watchdog's reason as LOST, unless it is a proven network breach or a
    // kubelet OOM kill, which keep their own stop reasons (docs/windows-sandbox-design.md §6). Every kind records what
    // its Pod said, so the reason is readable after the stop.
    const detail = !pod || nodeLost ? (row.kind === 'MACOS' ? MACHINE_GONE : RUN_POD_GONE) : row.kind === 'ANDROID' ? podFailure(pod, 'Android supervisor') : isMachine(row.kind) ? machineFailure(pod, row.kind) : podFailure(pod, 'The sandbox supervisor');
    const breach = isMachine(row.kind) ? !!pod && !nodeLost && machineReason(pod) === 'NETWORK_UNCONFINED' : row.kind === 'ANDROID' && !!pod && detail.includes('NETWORK_UNCONFINED');
    const reason: ManagedSandboxStopReason = breach ? 'NETWORK_UNCONFINED' : pod && oomKilled(pod) ? 'OUT_OF_MEMORY' : 'LOST';
    const now = this.now();
    // Its run is billed to the moment its Pod ended, when Kubernetes says when, not to the moment this step saw it.
    const ended = pod ? podEndedAt(pod, row.runStartedAt, now) : now;
    const moved = await inSandboxAccount(this.prisma, row.accountId, async tx => {
      if (!(await this.stopIn(tx, row, reason, now, ended))) return false;
      await tx.managedSandbox.update({ where: { id: row.id }, data: { failure: detail.slice(0, 4000), ...(breach && { networkBreachAt: now }) } });
      return true;
    });
    if (moved) this.waiting.delete(row.id);
    if (moved) this.log.warn(`sandbox ${row.id} stopped, ${reason}: its run Pod is ${nodeLost ? `on a node that has not reported since ${lostAt!.toISOString()}` : pod ? describePod(pod) : 'gone'}`);
    if (moved) await this.tell(row.id, reason === 'OUT_OF_MEMORY' ? 'OUT_OF_MEMORY' : 'STOPPED');
    return true;
  }

  /**
   * A reset of an Android device, or a Windows or macOS machine (docs/windows-sandbox-design.md §3): its ID recorded as a
   * `reset-R` exec row, RUNNING → STOPPING with a null stop reason, under the account's lock. The same ID returns the
   * same operation; another while one is pending is 409 ANDROID_RESET_IN_PROGRESS, WINDOWS_RESET_IN_PROGRESS or MACOS_RESET_IN_PROGRESS. A
   * machine's reset is bounded by its profile's canary deadline: a restore and §5's checks, as a canary proves them.
   */
  async beginReset(accountId: string, sandboxId: string, sessionId: string | null, resetId: string) {
    if (!/^[0-9a-f]{32}$/.test(resetId)) throw new BadRequestException('Invalid reset ID.');
    const commandId = 'reset-' + resetId;
    const operation = await inSandboxAccount(this.prisma, accountId, async tx => {
      const row = await tx.managedSandbox.findFirst({ where: { id: sandboxId, accountId, deploymentId: this.deploymentId } });
      if (!row) throw new NotFoundException('sandbox not found');
      if (!isEphemeralSandbox(row.kind)) throw new BadRequestException({ code: 'SANDBOX_ANDROID_REQUIRED', message: 'This operation requires an Android, Windows or macOS sandbox.' });
      const macos = row.kind === 'MACOS';
      const windows = row.kind === 'WINDOWS';
      const prior = await tx.managedSandboxExec.findUnique({ where: { sandboxId_commandId: { sandboxId, commandId } } });
      if (prior) {
        if (prior.sessionId !== sessionId) throw new NotFoundException('reset not found');
        return prior;
      }
      if (row.state === 'STOPPING' && !row.stopReason) {
        throw new ConflictException(macos ? { code: 'MACOS_RESET_IN_PROGRESS', message: 'This macOS sandbox is already resetting.' } : windows ? { code: 'WINDOWS_RESET_IN_PROGRESS', message: 'This Windows sandbox is already resetting.' }
          : { code: 'ANDROID_RESET_IN_PROGRESS', message: 'The device is already resetting.' });
      }
      if (row.state !== 'RUNNING') throw new ConflictException({ code: SANDBOX_NOT_RUNNING, message: macos ? 'Only a running macOS sandbox can reset.' : windows ? 'Only a running Windows sandbox can reset.' : 'Only a running Android device can reset.' });
      const seconds = macos ? (this.sandbox.macos?.enabled ? this.sandbox.macos.canary.deadlineSeconds : 180) : windows
        ? (this.sandbox.windows?.enabled ? this.sandbox.windows.canary.deadlineSeconds : 180)
        : (this.sandbox.android?.enabled ? this.sandbox.android.canary.bootTimeoutSeconds : 120);
      const now = this.now();
      await this.move(tx, row, { state: 'STOPPING', stopReason: null, stateDeadlineAt: new Date(now.getTime() + seconds * 1000) });
      return tx.managedSandboxExec.create({ data: { sandboxId, sessionId, commandId, startedAt: now } });
    });
    this.onChange(sandboxId);
    return operation;
  }

  /** Resume the same reset after a handover. PID 1 deduplicates its ID. A terminal stop wins under the account lock. */
  private async finishReset(row: ManagedSandbox, now: Date): Promise<boolean> {
    const pending = await this.prisma.managedSandboxExec.findFirst({
      where: { sandboxId: row.id, state: 'RUNNING', commandId: { startsWith: 'reset-' } },
    });
    const reset = pending?.commandId?.slice(6);
    if (row.kind === 'MACOS') return this.finishMacReset(row, pending?.id ?? null, reset ?? '', now);
    const pod = row.podName ? await this.kube.pods.get(row.podName) : null;
    let ready = false;
    if (reset && /^[0-9a-f]{32}$/.test(reset) && pod?.metadata.uid && sandboxPodState(pod).state === 'RUNNING'
        && row.stateDeadlineAt && now < row.stateDeadlineAt) {
      const exec = await this.kube.exec(pod.metadata.name, row.kind === 'WINDOWS'
        ? { container: WINDOWS_CONTAINER, command: [WINDOWS_INIT, 'ctl', 'reset', reset] }
        : { container: 'emulator', command: ['/.orbit/orbit-emu-init', 'ctl', 'reset', reset] });
      const timer = setTimeout(() => exec.close(), row.stateDeadlineAt.getTime() - now.getTime());
      timer.unref();
      try {
        const result = await exec.done;
        ready = result.exitCode === 0 && await this.supervisorState(row) === 'confined'
          && (await this.kube.pods.get(pod.metadata.name))?.metadata.uid === pod.metadata.uid;
      } finally { clearTimeout(timer); exec.close(); }
    }
    await this.endReset(row, pending?.id ?? null, ready ? { back: true, exitCode: 0 } : { back: false });
    return true;
  }

  /**
   * A Mac carries a reset through whoever waits for it, and answers the same ID again with how it ended. So a step waits
   * a moment and leaves: every other sandbox is stepped meanwhile. One the Mac refused (its console is locked) left the
   * machine as it was, and the sandbox runs on.
   */
  private async finishMacReset(row: ManagedSandbox, pending: string | null, reset: string, now: Date): Promise<boolean> {
    if (!/^[0-9a-f]{32}$/.test(reset) || !row.stateDeadlineAt || now >= row.stateDeadlineAt) {
      await this.endReset(row, pending, { back: false });
      return true;
    }
    const name = this.runNameOf(row);
    const machine = await this.podsOf(row).get(name);
    if (sandboxPodState(machine).state !== 'RUNNING') {
      await this.endReset(row, pending, { back: false, failure: machine ? machineFailure(machine, 'MACOS') : MACHINE_GONE,
        breach: machine !== null && machineReason(machine) === 'NETWORK_UNCONFINED' });
      return true;
    }
    const said: Buffer[] = [];
    const exec = await this.macs.exec(row.macHost, name, { command: ['reset', reset], onStderr: (chunk) => said.push(chunk) });
    const timer = setTimeout(() => exec.close(), MAC_RESET_WAIT_MS);
    timer.unref();
    let exitCode: number | null;
    try {
      ({ exitCode } = await exec.done);
    } catch {
      return true; // it goes on, or the Mac went: the next step finds which
    } finally {
      clearTimeout(timer);
      exec.close();
    }
    if (exitCode === 0) {
      if (await this.supervisorState(row) === 'confined') await this.endReset(row, pending, { back: true, exitCode: 0 });
      return true;
    }
    const after = await this.podsOf(row).get(name);
    // One that began and failed took the machine with it, which the next step reads.
    if (sandboxPodState(after).state !== 'RUNNING' || after?.metadata.annotations?.[MAC_RESET_ANNOTATION] === reset) return true;
    this.log.warn(`sandbox ${row.id}: the Mac ${row.macHost} refused its reset, and it runs on: ${Buffer.concat(said).toString('utf8').trim()}`);
    await this.endReset(row, pending, { back: true, exitCode: 1 });
    return true;
  }

  /** A reset is over: the sandbox runs again, with the reset's exit code recorded, or it is lost. A terminal stop wins. */
  private async endReset(row: ManagedSandbox, pending: string | null, how: { back: true; exitCode: number } | { back: false; failure?: string; breach?: boolean }): Promise<void> {
    const lost = await inSandboxAccount(this.prisma, row.accountId, async tx => {
      const current = await tx.managedSandbox.findUniqueOrThrow({ where: { id: row.id } });
      if (current.state !== 'STOPPING' || current.stopReason !== null) return false;
      if (pending && !(await tx.managedSandboxExec.updateMany({ where: { id: pending, state: 'RUNNING' },
        data: { state: 'EXITED', endedAt: this.now(), exitCode: how.back ? how.exitCode : 1, attachedCount: 0 } })).count) return false;
      if (how.back) await this.move(tx, current, { state: 'RUNNING', stateDeadlineAt: null });
      else if (await this.stopIn(tx, current, how.breach ? 'NETWORK_UNCONFINED' : 'LOST', this.now())) {
        await tx.managedSandbox.update({ where: { id: row.id }, data: { failure: (how.failure ?? RESET_NOT_READY).slice(0, 4000), ...(how.breach && { networkBreachAt: this.now() }) } });
        return true;
      }
      return false;
    });
    if (lost) await this.tell(row.id, 'STOPPED');
  }

  /** STOPPING: the run Pod deleted, with its grace, or past the deadline with none; STOPPED once it is gone. */
  private async finishStop(row: ManagedSandbox, now: Date): Promise<boolean> {
    const pod = await this.podsOf(row).get(this.runNameOf(row));
    if (pod) {
      const late = row.stateDeadlineAt !== null && now >= row.stateDeadlineAt;
      // The supervisor's SIGTERM, its 20 s wait and its sync (§4.3); past STOPPING's deadline, no grace (§6).
      if (late || !pod.metadata.deletionTimestamp) await this.deletePod(pod, late ? 0 : SANDBOX_TERMINATION_GRACE_SECONDS, this.podsOf(row));
      this.waiting.set(row.id, late ? 'waiting for its run Pod to go after a delete with no grace' : 'waiting for its run Pod to stop');
      return true;
    }
    const ephemeral = isEphemeralSandbox(row.kind);
    const stopped = await inSandboxAccount(this.prisma, row.accountId, async (tx) => {
      const moved = await this.move(tx, row, {
        state: ephemeral ? 'PURGED' : 'STOPPED',
        ...(ephemeral && { purgedAt: now }),
        stoppedAt: now,
        purgeAt: ephemeral ? null : new Date(now.getTime() + SANDBOX_KEEP_DAYS * DAY_MS),
        podName: null,
        stateDeadlineAt: null,
      });
      if (!moved) return false;
      if (ephemeral) await recordSandboxEvent(tx, { sandboxId: row.id, kind: 'PURGED', at: now, purgeReason: row.purgeReason ?? undefined });
      await releaseSandboxCompute(tx, row.id, now);
      await this.endExecs(tx, row.id, execEndOf(row.stopReason), now);
      return true;
    });
    if (stopped) {
      this.waiting.delete(row.id);
      this.log.log(`sandbox ${row.id} stopped (${row.stopReason})`);
    }
    return false;
  }

  /**
   * CANCELLED, FAILED and PURGED: no Pod of the sandbox is left, and the volume goes unless it is kept, which only
   * STOPPED or FAILED after first run is (§6). True while a Pod is still going.
   */
  private async settle(row: ManagedSandbox): Promise<boolean> {
    let podsLeft = false;
    const pods = this.podsOf(row);
    for (const name of row.kind === 'MACOS' ? [this.runNameOf(row)] : [sandboxUnpackPodName(row.id), sandboxRunPodName(row.id)]) {
      const pod = await pods.get(name);
      if (!pod) continue;
      podsLeft = true;
      await this.deletePod(pod, 0, pods);
    }
    if (isSandboxUnkept(row) && row.reservedDiskGiB > 0) await this.dropVolume(row);
    if (!podsLeft && row.podName !== null) await this.transition(row, { podName: null });
    return podsLeft;
  }

  // ---- transitions -----------------------------------------------------------------------------------------------

  /** A purge (EXPIRED) or a delete: PURGED, compute given back if it held some, then its Pods and volume deleted. */
  private async purge(accountId: string, sandboxId: string, reason: ManagedSandboxPurgeReason, now: Date): Promise<ManagedSandbox> {
    const row = await inSandboxAccount(this.prisma, accountId, async (tx) => {
      const found = await tx.managedSandbox.findFirst({ where: { id: sandboxId, accountId, deploymentId: this.deploymentId } });
      if (!found) throw new NotFoundException('sandbox not found');
      if (found.state === 'PURGED') return found;
      if (isEphemeralSandbox(found.kind) && found.reservedPods > 0 && reason !== 'EXPIRED') {
        if (found.state !== 'STOPPING' || found.stopReason === null) await this.stopIn(tx, found, stopReasonOfPurge(reason), now);
        return tx.managedSandbox.update({ where: { id: found.id }, data: { purgeReason: reason } });
      }
      const kept = found.state === 'STOPPED' || (found.state === 'FAILED' && found.hasRun);
      // The clock takes only what is still kept and due: a sandbox woken in the meantime is not purged (§6).
      if (reason === 'EXPIRED' && !(kept && found.purgeAt && found.purgeAt <= now)) return found;
      await this.purgeIn(tx, found, reason, now);
      return tx.managedSandbox.findFirstOrThrow({ where: { id: found.id } });
    });
    if (row.state === 'STOPPING') this.onChange(row.id);
    if (row.state === 'PURGED') {
      this.waiting.delete(row.id);
      // At once: its Pods (a running one has no grace to wait out) and its volume, which takes the RBD image with it.
      await this.settle(row);
      this.onChange(row.id);
    }
    return row;
  }

  /**
   * PURGED, in the account's transaction, as read there: compute given back if it held some, a queued one taken out
   * of the queue, its preview routes deleted, and its line of history. True when this moved it. Its Pods and volume go
   * once it has committed.
   */
  private async purgeIn(tx: Prisma.TransactionClient, found: ManagedSandbox, reason: ManagedSandboxPurgeReason, now: Date): Promise<boolean> {
    const running = found.reservedPods > 0;
    const queued = found.state === 'QUEUED';
    const moved = await this.move(tx, found, {
      state: 'PURGED',
      purgeReason: reason,
      purgedAt: now,
      stateDeadlineAt: null,
      ...(running && found.hasRun ? { stopReason: stopReasonOfPurge(reason), stoppedAt: now } : {}),
      ...(queued ? { ...NOT_QUEUED, queuedMs: waitedMs(found, now) } : {}),
    });
    // A delete takes a queued sandbox out of the queue (§16.4).
    if (moved && queued) await this.queueEndedIn(tx, found, 'CANCELLED', now);
    if (moved) await tx.managedSandboxRoute.deleteMany({ where: { sandboxId: found.id } });
    if (moved) await recordSandboxEvent(tx, { sandboxId: found.id, kind: 'PURGED', purgeReason: reason, at: now });
    if (moved && running) {
      await releaseSandboxCompute(tx, found.id, now);
      await this.endExecs(tx, found.id, 'KILLED', now);
      await closeSandboxRun(tx, found.id, now);
    }
    return moved;
  }

  /**
   * The namespace's quota refused `row`'s volume (§16.13, the owner's decision of 2026-12-15): the deployment's oldest
   * stopped sandboxes, of any account, are deleted until it fits, as `sandbox_delete` deletes one (`purgeIn`, then
   * `settle`), with the purge reason RECYCLED. Nothing is deleted when the refusal names anything a volume does not
   * give back, or when even every stopped sandbox would not be enough. Never throws: the row is queued either way.
   */
  private async makeRoom(row: ManagedSandbox, error: KubeApiError): Promise<void> {
    const short = volumeShortfall(error);
    if (!short) return;
    const now = this.now();
    let evicted: ManagedSandbox[];
    try {
      evicted = await inSandboxRoom(this.prisma, this.deploymentId, (tx) => this.evictIn(tx, row, short, now));
    } catch (failure) {
      this.log.error(`sandbox ${row.id}: no room could be made for its volume, and it waits in the queue: ${(failure as Error).message}`);
      return;
    }
    for (const gone of evicted) {
      this.log.warn(
        `sandbox ${gone.id} of account ${gone.accountId} (${gone.diskGiB} GiB, last stopped ${gone.stoppedAt?.toISOString() ?? 'never'}) was deleted to make room for sandbox ${row.id}: the namespace's ResourceQuota refused its volume`,
      );
      this.waiting.delete(gone.id);
      try {
        await this.settle(gone);
      } catch (failure) {
        this.log.error(`sandbox ${gone.id}: its volume was not deleted after it was deleted to make room, and is tried again: ${(failure as Error).message}`);
      }
      this.onChange(gone.id);
    }
  }

  /**
   * The choice of `makeRoom`, under the deployment's room lock: what is needed is the refusal's shortfall, plus the
   * volumes of the queued requests ahead of `row` that wait for theirs (when they fit together), less the volumes
   * Kubernetes may still count (purged in the last 30 s, or whose claim deletion Orbit has not seen through). The
   * oldest kept sandboxes that hold no compute and name no Pod are purged until it is covered, each re-read under its
   * account's lock. The rows purged here.
   */
  private async evictIn(tx: Prisma.TransactionClient, row: ManagedSandbox, short: VolumeShortfall, now: Date): Promise<ManagedSandbox[]> {
    const asking = await tx.managedSandbox.findFirst({ where: { id: row.id, deploymentId: this.deploymentId, state: 'QUEUED', queuedFrom: 'PROVISIONING' } });
    if (!asking) return [];
    const going = await tx.managedSandbox.findMany({
      where: {
        deploymentId: this.deploymentId,
        state: 'PURGED',
        pvcName: { not: null },
        diskGiB: { gt: 0 },
        OR: [{ reservedDiskGiB: { gt: 0 } }, { purgedAt: { gte: new Date(now.getTime() - SANDBOX_ROOM_SETTLE_MS) } }],
      },
      select: { diskGiB: true },
    });
    const ahead = await tx.managedSandbox.findMany({
      where: {
        deploymentId: this.deploymentId,
        state: 'QUEUED',
        queuedFrom: 'PROVISIONING',
        ...(billingEnabled() ? { allowanceHold: null } : {}),
        OR: [{ requestedAt: { lt: asking.requestedAt } }, { requestedAt: asking.requestedAt, id: { lt: asking.id } }],
      },
      select: { diskGiB: true },
    });
    const evictable = { deploymentId: this.deploymentId, kind: 'LINUX', reservedDiskGiB: { gt: 0 }, reservedPods: 0, podName: null, OR: [{ state: 'STOPPED' }, { state: 'FAILED', hasRun: true }] } satisfies Prisma.ManagedSandboxWhereInput;
    const candidates = await tx.managedSandbox.findMany({
      where: evictable,
      orderBy: [{ stoppedAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, accountId: true, diskGiB: true },
    });
    const sum = (rows: Array<{ diskGiB: number }>) => rows.reduce((total, r) => total + r.diskGiB * GIB, 0);
    /**
     * The oldest candidates that cover what `waiting` needs beside `row`; null when all of them would not. Whether it
     * can fit is judged as if the volumes still going were already counted out, and how much to delete as if they
     * were not yet: either way, the doubt deletes less, never more.
     */
    const covering = (waiting: Array<{ diskGiB: number }>) => {
      const rawBytes = short.storageBytes === undefined ? 0 : short.storageBytes + sum(waiting);
      const rawClaims = short.claims === undefined ? 0 : short.claims + waiting.length;
      if (rawBytes > sum(candidates) || rawClaims > candidates.length) return null;
      const [needBytes, needClaims] = [rawBytes - sum(going), rawClaims - going.length];
      const chosen: typeof candidates = [];
      let [bytes, claims] = [0, 0];
      for (const candidate of candidates) {
        if (bytes >= needBytes && claims >= needClaims) break;
        chosen.push(candidate);
        bytes += candidate.diskGiB * GIB;
        claims += 1;
      }
      return chosen;
    };
    const chosen = (ahead.length ? covering(ahead) : null) ?? covering([]) ?? [];
    const evicted: ManagedSandbox[] = [];
    for (const { id, accountId } of chosen) {
      await lockSandboxAccount(tx, accountId);
      // Read again under its account's lock: one woken or deleted since is passed over.
      const found = await tx.managedSandbox.findFirst({ where: { ...evictable, id } });
      if (found && (await this.purgeIn(tx, found, 'RECYCLED', now))) evicted.push(await tx.managedSandbox.findFirstOrThrow({ where: { id } }));
    }
    return evicted;
  }

  /**
   * The sandbox a create recycled is PURGED already (managed-sandbox-capacity.ts): its volume goes now, with no Pod
   * started, as after a delete. The create it made room for is committed, so a volume Kubernetes will not delete now
   * does not fail it: the row still holds its disk, and the worker's next pass deletes it (`due`).
   */
  private async dropRecycled(row: ManagedSandbox): Promise<void> {
    this.waiting.delete(row.id);
    this.log.log(`sandbox ${row.id} was recycled: its account was at the limit of ${this.keptLimit} kept sandboxes, and it was the oldest stopped one`);
    try {
      await this.settle(row);
    } catch (error) {
      this.log.error(`sandbox ${row.id}: its volume was not deleted after it was recycled and is tried again: ${(error as Error).message}`);
    }
    this.onChange(row.id);
  }

  /** FAILED, with `failure`, outside any transaction of the caller's; `settle` then takes what the failure leaves. */
  private async fail(row: ManagedSandbox, failure: string): Promise<void> {
    const now = this.now();
    const failed = await inSandboxAccount(this.prisma, row.accountId, (tx) => this.failIn(tx, row, failure, now));
    if (!failed) return;
    this.waiting.delete(row.id);
    this.log.warn(`sandbox ${row.id} failed: ${failure}`);
    await this.tell(row.id, 'FAILED');
  }

  /**
   * FAILED, in the account's transaction, with its compute given back there. One that has run (a wake that failed) is
   * kept as a stopped one is, from now; one that never ran keeps nothing, and its volume goes next (§6).
   */
  private async failIn(
    tx: Prisma.TransactionClient,
    row: ManagedSandbox,
    failure: string,
    now: Date,
    /** How the wait ended, for a row that is QUEUED: a stop is a cancel. */
    queueOutcome: ManagedSandboxQueueOutcome = 'CANCELLED',
  ): Promise<boolean> {
    const queued = row.state === 'QUEUED';
    const moved = await this.move(tx, row, {
      state: 'FAILED',
      failure: failure.slice(0, 4000),
      stateDeadlineAt: null,
      ...(row.hasRun ? { stoppedAt: now, purgeAt: new Date(now.getTime() + SANDBOX_KEEP_DAYS * DAY_MS) } : {}),
      ...(queued ? { ...NOT_QUEUED, queuedMs: waitedMs(row, now) } : {}),
    });
    if (!moved) return false;
    await releaseSandboxCompute(tx, row.id, now);
    if (queued) await this.queueEndedIn(tx, row, queueOutcome, now);
    await recordSandboxEvent(tx, { sandboxId: row.id, kind: 'FAILED', detail: failure.slice(0, 4000), at: now });
    return true;
  }

  /**
   * CANCELLED, in the account's transaction, with compute given back there, stopReason recorded, and a STOPPED history
   * event written. Its volume goes next in `settle` (§6).
   */
  private async cancelIn(
    tx: Prisma.TransactionClient,
    row: ManagedSandbox,
    reason: ManagedSandboxStopReason,
    now: Date,
  ): Promise<boolean> {
    const queued = row.state === 'QUEUED';
    const moved = await this.move(tx, row, {
      state: 'CANCELLED',
      stopReason: reason,
      stoppedAt: now,
      stateDeadlineAt: null,
      ...(queued ? { ...NOT_QUEUED, queuedMs: waitedMs(row, now) } : {}),
    });
    if (!moved) return false;
    await releaseSandboxCompute(tx, row.id, now);
    if (queued) await this.queueEndedIn(tx, row, 'CANCELLED', now);
    await recordSandboxEvent(tx, { sandboxId: row.id, kind: 'STOPPED', stopReason: reason, at: now });
    return true;
  }

  /** A queued request's waiting is over, in the transaction that took it out of the queue: how, and how long in all. */
  private async queueEndedIn(tx: Prisma.TransactionClient, row: ManagedSandbox, outcome: ManagedSandboxQueueOutcome, now: Date): Promise<void> {
    await recordSandboxEvent(tx, { sandboxId: row.id, kind: 'QUEUE_ENDED', queueOutcome: outcome, waitedMs: waitedMs(row, now), at: now });
  }

  /**
   * A stop is recorded, in the account's transaction: STOPPING for `reason`, its line of history written, and its run,
   * if it had started one, ended here: core-hours count a run up to the moment its stop is recorded, or to `runEndedAt`
   * for a run whose Pod had already ended by itself.
   */
  private async stopIn(tx: Prisma.TransactionClient, row: ManagedSandbox, reason: ManagedSandboxStopReason, now: Date, runEndedAt = now): Promise<boolean> {
    const queued = row.state === 'QUEUED';
    const moved = await this.move(tx, row, {
      state: 'STOPPING',
      stopReason: reason,
      stateDeadlineAt: deadlineOf(this.deadlines, 'STOPPING', now),
      ...(queued ? { ...NOT_QUEUED, queuedMs: waitedMs(row, now) } : {}),
    });
    if (!moved) return false;
    // A queued wake that is stopped left the queue (§16.4); STOPPING then finds no run Pod, or deletes the one a pass made.
    if (queued) await this.queueEndedIn(tx, row, 'CANCELLED', now);
    await recordSandboxEvent(tx, { sandboxId: row.id, kind: 'STOPPED', stopReason: reason, at: now });
    if (isEphemeralSandbox(row.kind)) await this.endExecs(tx, row.id, execEndOf(reason), now);
    await closeSandboxRun(tx, row.id, runEndedAt);
    return true;
  }

  // ---- the queue (§16) ---------------------------------------------------------------------------------------------

  /** The gate (§16.2): an earlier request, no larger than this one, is queued for the same kind of room. */
  private gated(row: ManagedSandbox, room: SandboxRoom): Promise<boolean> {
    return queuedAheadNoLarger(this.prisma, this.deploymentId, room, row, row);
  }

  /**
   * The namespace's ResourceQuota refused the sandbox's volume or a Pod: there is no room for it now, and Orbit stops
   * nothing to make some (§5); for a volume, the caller then deletes stopped sandboxes for it (`makeRoom`, §16.13). It
   * joins the queue from the state it is in (§16.1). Kubernetes' own words, which carry
   * the quota's figures, go to the operator's log only. A refused Pod with no other Pod of the deployment in the
   * namespace is the first of the two refusals that say it cannot fit (§16.4).
   */
  private async refusedRoom(row: ManagedSandbox, what: string, error: KubeApiError, pod: boolean): Promise<void> {
    this.log.warn(`sandbox ${row.id}: the namespace's ResourceQuota refused ${what} (${row.state}); it is queued for room: ${error.message}`);
    await this.enqueue(row, { cause: 'QUOTA', lone: pod && (await this.aloneInNamespace()) });
  }

  /**
   * The scheduler has found no node with room for the row's Pod for 30 seconds (§16.11, S33): no room, as a quota
   * refusal is. The Pod is deleted first, with no grace and with the `uid` it was judged on, so only that Pod goes; a
   * 409 says another step got there first, and that step moves the row. Then the row is queued from the state it is in,
   * its volume and reservation kept, with the time its Pod waited unscheduled counted as waiting for room. Nothing
   * makes a pass due: deleting the Pod gives the node no room. The scheduler's whole message goes to the operator's
   * log only. An apiserver killed in between leaves a row with no Pod, whose next step asks for one again.
   */
  private async requeueUnschedulable(row: ManagedSandbox, pod: Pod): Promise<void> {
    try {
      await this.kube.pods.delete(pod.metadata.name, { uid: pod.metadata.uid, gracePeriodSeconds: 0 });
    } catch (error) {
      if (error instanceof KubeApiError && (error.status === 409 || error.status === 404)) return;
      throw error;
    }
    const made = Date.parse(pod.metadata.creationTimestamp ?? '');
    const unscheduledMs = Number.isNaN(made) ? 0 : Math.max(0, this.now().getTime() - made);
    if (await this.enqueue(row, { cause: 'SCHEDULER', waitedMs: unscheduledMs })) {
      this.log.warn(`sandbox ${row.id}: the scheduler could not place its ${pod.metadata.name} Pod (${row.state}) for 30 s; it is queued for room: ${schedulerMessage(pod)}`);
    }
  }

  /** Whether the row's run Pod can be given what it needs of the KVM Node: always for Linux (`kvmSlotFree`, §16.11). */
  private async hasSlot(row: ManagedSandbox): Promise<boolean> {
    const config = row.kind === 'WINDOWS' ? this.sandbox.windows : row.kind === 'ANDROID' ? this.sandbox.android : undefined;
    return !config?.enabled || kvmSlotFree(this.kube, config, sandboxRunPodName(row.id));
  }

  /**
   * QUEUED, from the state the row is in, which it goes back to: its Pod's name and its reservation stay as they are,
   * and it has no deadline (S35). `cause` says why (§16.11); `lone` is the first of the cannot-fit rule's two refusals,
   * and any other entry clears it; `waitedMs` is time already spent waiting for room before this entry (a Pod's
   * unscheduled time). The first time a request is queued its history says so and its session is told; a return to the
   * queue writes nothing more. The compare-and-set also holds the wait the row was read with, so a step that read the
   * row before it went through the queue and back never moves it.
   */
  private async enqueue(row: ManagedSandbox, how: { cause: ManagedSandboxQueueCause; lone?: boolean; waitedMs?: number }): Promise<boolean> {
    const now = this.now();
    const first = row.queuedMs === 0;
    const queued = await inSandboxAccount(this.prisma, row.accountId, async (tx) => {
      const moved = await this.move(tx, row, {
        state: 'QUEUED',
        queuedFrom: row.state,
        queuedAt: now,
        queueCause: how.cause,
        queueEmptyRefusedAt: how.lone ? now : null,
        queuedMs: row.queuedMs + Math.round(how.waitedMs ?? 0),
        stateDeadlineAt: null,
        // A queued sandbox has no stop time (§16.1): a wake's is its last run's until it runs again.
        stopsAt: null,
        // The slot it was given, or hoped for, is anyone's.
        ...(row.kind === 'MACOS' && { macHost: null }),
      }, { queuedMs: row.queuedMs });
      if (!moved) return false;
      if (first) await recordSandboxEvent(tx, { sandboxId: row.id, kind: 'QUEUED', queueCause: how.cause, at: now });
      await sandboxQueueJoined(tx, this.deploymentId, now);
      return true;
    });
    if (!queued) return false;
    this.waiting.delete(row.id);
    if (first) await this.tell(row.id, 'QUEUED');
    return true;
  }

  /**
   * Room was found: the row goes back to the state it left, with that state's deadline counted afresh and this wait
   * added to the request's total (§16.1). A compare-and-set, as every move is, so a row leaves the queue once.
   */
  private async dequeue(row: ManagedSandbox, given: { macHost?: string } = {}): Promise<boolean> {
    const from = row.queuedFrom ?? 'RESOLVING';
    const now = this.now();
    const moved = await this.transition(row, {
      state: from,
      ...given,
      ...NOT_QUEUED,
      queuedMs: waitedMs(row, now),
      stateDeadlineAt: deadlineOf(this.deadlines, from as DeadlineState, now, { imageBytes: row.imageSizeBytes }),
    });
    if (moved) this.onChange(row.id);
    if (moved && from === 'WAKING') void this.previewMountChanged(row.id);
    return moved;
  }

  /**
   * A queued request that cannot fit, in the cluster or in its account's plan, ends without running (§16.4); since S35
   * nothing else ends one for its wait. As before the queue, a create is FAILED with SANDBOX_NO_CAPACITY, its reservation
   * released and its volume deleted next; a wake is STOPPED with NO_CAPACITY, its volume kept and a purge date 30 days on.
   */
  private async endQueued(row: ManagedSandbox, failure = SANDBOX_CANNOT_FIT_FAILURE): Promise<void> {
    const now = this.now();
    const outcome = 'CANNOT_FIT';
    if (row.queuedFrom !== 'WAKING') {
      const failed = await inSandboxAccount(this.prisma, row.accountId, (tx) => this.failIn(tx, row, failure, now, outcome));
      if (!failed) return;
      this.log.warn(`sandbox ${row.id} left the queue (${outcome}) and failed: ${failure}`);
      await this.tell(row.id, 'FAILED');
      return;
    }
    const stopped = await inSandboxAccount(this.prisma, row.accountId, async (tx) => {
      const moved = await this.move(tx, row, {
        state: 'STOPPED',
        stopReason: 'NO_CAPACITY',
        failure,
        stoppedAt: now,
        purgeAt: new Date(now.getTime() + SANDBOX_KEEP_DAYS * DAY_MS),
        podName: null,
        stateDeadlineAt: null,
        ...NOT_QUEUED,
        queuedMs: waitedMs(row, now),
      });
      if (!moved) return false;
      await releaseSandboxCompute(tx, row.id, now);
      await this.queueEndedIn(tx, row, outcome, now);
      await recordSandboxEvent(tx, { sandboxId: row.id, kind: 'STOPPED', stopReason: 'NO_CAPACITY', at: now });
      return true;
    });
    if (!stopped) return;
    this.log.warn(`sandbox ${row.id} left the queue (${outcome}) and is stopped again, its volume kept: ${failure}`);
    await this.dropRunPod(row);
    await this.tell(row.id, 'NO_CAPACITY');
  }

  /** A row that ended STOPPED while queued deletes the run Pod a pass may have made for it, by name, if it is there (§16.3). */
  private async dropRunPod(row: ManagedSandbox): Promise<void> {
    try {
      const pod = await this.kube.pods.get(sandboxRunPodName(row.id));
      if (pod) await this.deletePod(pod, 0);
    } catch (error) {
      this.log.warn(`sandbox ${row.id}: its run Pod could not be looked for after it left the queue; the sweep deletes one after its grace: ${(error as Error).message}`);
    }
  }

  /**
   * Whether the namespace holds no Pod of this deployment that counts in the quota: no sandbox's, no canary's. The
   * manager lists Pods, never the quota (§16.4). A Pod in a terminal phase holds nothing, as Kubernetes counts it.
   */
  private async aloneInNamespace(): Promise<boolean> {
    const pods = await this.kube.pods.list({ labelSelector: `${SANDBOX_DEPLOYMENT_LABEL}=${this.deploymentId}` });
    return !pods.some((pod) => pod.status?.phase !== 'Succeeded' && pod.status?.phase !== 'Failed');
  }

  /**
   * One pass over the queue, if one is due and no other apiserver is making one (§16.3). The worker calls it on every
   * poll; it costs one read while nothing is queued.
   *
   *   1. this apiserver's readiness (§16.6): a real refusal tries nothing and holds no lease, so another apiserver
   *      whose readiness holds can pass; a canary that is due runs first, and refused room again ends the pass, since
   *      nothing queued is smaller than it;
   *   2. the queue in order (`requestedAt`, then id), each request the skip rule allows asked for under the name its
   *      row expects;
   *   3. given the object, or finding it already there, the row goes back to the state it left; refused, it stays and
   *      its size is noted for the skip rule;
   *      The macOS ones come last: each is given the first proven Mac with a free slot, and once one finds none the
   *      later ones wait with it. They share no room with the rest, and a Mac that is slow to answer holds none up;
   *   4. the lease is cleared;
   *   5. the KVM canaries that are due are asked for, in what room is left, and not waited for: each gates only its
   *      own profile's queued sandboxes, which step 2 passed over.
   *
   * Nothing but the order rests on the lease: the names are the rows', every move is a compare-and-set, and the cap is
   * counted under the account's lock. A holder that is killed leaves its lease to run out, and the next pass finds
   * the Pod it made under the same name.
   */
  async queuePass(): Promise<SandboxQueuePass> {
    const pass: SandboxQueuePass = { outcome: 'idle', tried: [], moved: [] };
    if (!this.enabled) return pass;
    const kinds = await this.prisma.managedSandbox.findMany({ distinct: ['kind'], select: { kind: true }, where: { deploymentId: this.deploymentId, state: 'QUEUED' } });
    if (!kinds.length) return pass;
    // Android, Windows and macOS requests are gated by their own readiness, never by Linux's (docs/windows-sandbox-design.md §5).
    const hasAndroid = kinds.some(row => isEphemeralSandbox(row.kind));
    const hasLinux = kinds.some(row => row.kind === 'LINUX');
    const canaryDue = () => hasLinux && (this.readiness?.canaryIsDueForQueue?.() ?? false);
    if (!hasAndroid && !canaryDue() && (await this.readiness?.refusal())) return { ...pass, outcome: 'refused' };
    if (!(await this.takePassLease())) return { ...pass, outcome: 'not-due' };
    let retryNow = false;
    /** The KVM profiles with a queued sandbox held back by their canary, in the queue's order. */
    const gating: KvmProfile[] = [];
    try {
      const canary = canaryDue() ? this.readiness!.startCanary?.() : hasLinux && this.readiness?.canaryRun?.();
      if (canary) await this.holdingPassLease(canary);
      const linuxWaiting = this.readiness?.waitingForRoom?.();
      if (!hasAndroid && linuxWaiting) return { ...pass, outcome: 'no-room' };
      const linuxRefused = hasLinux && await this.readiness?.refusal();
      if (!hasAndroid && linuxRefused) {
        retryNow = true;
        return { ...pass, outcome: 'refused' };
      }
      pass.outcome = 'passed';
      const queued = await this.prisma.managedSandbox.findMany({
        where: { deploymentId: this.deploymentId, state: 'QUEUED' },
        orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }],
      });
      const accountIds = [...new Set(queued.map((row) => row.accountId))];
      const teamAccounts = new Set(
        accountIds.length === 0
          ? []
          : (await this.prisma.account.findMany({
              where: { id: { in: accountIds }, kind: 'TEAM' },
              select: { id: true },
            })).map(({ id }) => id),
      );
      const billed = billingEnabled();
      // The skip (§16.2): what was not given room in this pass, by the kind of room it waits for.
      const waiting: Record<SandboxRoom | 'kvm', SandboxAsk[]> = { compute: [], volume: [], kvm: [] };
      let macsFull = false;
      let macsConsoleLocked: boolean | undefined;
      const allMacsConsoleLocked = async () => {
        if (macsConsoleLocked === undefined) macsConsoleLocked = await this.readiness?.macos?.refreshConsoleLocks() ?? false;
        return macsConsoleLocked;
      };
      for (const row of [...queued.filter(({ kind }) => kind !== 'MACOS'), ...queued.filter(({ kind }) => kind === 'MACOS')]) {
        if (row.allowanceHold !== null || teamAccounts.has(row.accountId) || (billed && billingLimitsEnforced())) {
          if (!(await this.renewPassLease())) break;
          const held = billed
            ? await this.heldByPlanInQueue(row).catch((error: Error) => {
              this.log.error(`sandbox ${row.id}: its account's allowance could not be read and is on the next pass: ${error.message}`);
              return true;
            })
            : await this.heldByAllowanceInQueue(row);
          if (held) {
            pass.tried.push(row.id);
            continue;
          }
        }
        if (row.kind === 'MACOS') {
          if (await allMacsConsoleLocked()) {
            if (!(await this.renewPassLease())) break;
            pass.tried.push(row.id);
            await this.fail(row, `STARTING: CONSOLE_LOCKED: ${MACOS_LOCKED}`);
            continue;
          }
          if (macsFull || !(await this.readiness?.macos?.proven())?.length) continue;
          if (!(await this.renewPassLease())) break;
          pass.tried.push(row.id);
          const host = await this.freeMac(row);
          if (host !== null && await this.dequeue(row, { macHost: host })) pass.moved.push(row.id);
          else if (host === null) {
            macsFull = true;
            if (row.queueCause !== 'SCHEDULER') await this.transition(row, { queueCause: 'SCHEDULER' });
          }
          continue;
        }
        if (row.kind === 'ANDROID') {
          const profile = row.androidProfile;
          if ((profile !== 'api36-phone' && profile !== 'api36-tablet') || !this.readiness?.androidRefusal) continue;
          if (this.readiness.androidCanaryPending?.(profile)) {
            gating.push({ kind: 'ANDROID', profile });
            await this.behindItsCanary(row);
            continue;
          }
          if (await this.readiness.androidRefusal(profile) || this.readiness.androidWaitingForRoom?.(profile)) continue;
        } else if (row.kind === 'WINDOWS') {
          // A queued Windows Pod may start only after a successful proof of its profile.
          const profile = windowsProfiles.find(known => known === row.windowsProfile);
          if (!profile || !this.readiness?.windowsRefusal) continue;
          if (this.readiness.windowsCanaryPending?.(profile)) {
            gating.push({ kind: 'WINDOWS', profile });
            await this.behindItsCanary(row);
            continue;
          }
          if (await this.readiness.windowsRefusal(profile) || this.readiness.windowsWaitingForRoom?.(profile)) continue;
        } else if (linuxWaiting || linuxRefused) continue;
        const room = roomQueuedFor(row.queuedFrom);
        // The node's KVM slots are shared by Android and Windows: one that found none free holds back the other.
        if (isEphemeralSandbox(row.kind) && waiting.kvm.length > 0) {
          if (row.queueCause !== 'SCHEDULER') await this.transition(row, { queueCause: 'SCHEDULER', queueEmptyRefusedAt: null });
          continue;
        }
        if (waiting[room].some((earlier) => noSmaller(room, row, earlier))) continue;
        if (!(await this.renewPassLease())) break;
        pass.tried.push(row.id);
        let given: 'room' | 'none' | 'place' | 'no-slot';
        try {
          given = await this.tryQueued(row);
        } catch (error) {
          this.log.error(`sandbox ${row.id}: asking for its room failed and is tried again on the next pass: ${(error as Error).message}`);
          given = 'none';
        }
        if (given === 'room' || given === 'place') pass.moved.push(row.id);
        // One that was not given room is not passed by a later one that is no smaller; nor is one that went back to
        // RESOLVING, which holds its place and has not asked for its room yet; nor, in this pass, one the scheduler
        // refused before, which is presumed refused again once given its Pod: the scheduler answers 30 s later (§16.11).
        if (given === 'no-slot') waiting.kvm.push(row);
        else if (given !== 'room' || row.queueCause === 'SCHEDULER') waiting[isEphemeralSandbox(row.kind) && row.queueCause === 'SCHEDULER' ? 'kvm' : room].push(row);
      }
      return pass;
    } finally {
      await this.clearPassLease(retryNow);
      void this.readiness?.afterQueuePass?.(gating);
    }
  }

  /**
   * Re-checks a queued team sandbox against its team's and member's allowances under the account's lock (§8.1). While
   * held, it stays QUEUED without blocking other accounts' sandboxes in `waiting`; once free, `allowanceHold` is cleared
   * so its active slot is counted before the next queued sandbox of the same team is checked.
   */
  private async heldByAllowanceInQueue(row: ManagedSandbox): Promise<boolean> {
    const now = this.now();
    return inSandboxAccount(this.prisma, row.accountId, async (tx) => {
      const fresh = await tx.managedSandbox.findFirst({ where: { id: row.id, state: 'QUEUED' } });
      if (!fresh) return false;
      const hold = await sandboxAllowanceHold(tx, {
        accountId: fresh.accountId,
        excludeSandboxId: fresh.id,
        runActorId: fresh.runActorId,
        at: now,
      });
      if (hold !== null) {
        if (fresh.allowanceHold !== hold || fresh.queueCause !== 'QUOTA') {
          await this.move(tx, fresh, { allowanceHold: hold, queueCause: 'QUOTA', queueEmptyRefusedAt: null });
        }
        return true;
      }
      if (fresh.allowanceHold !== null) {
        await this.move(tx, fresh, { allowanceHold: null });
      }
      return false;
    });
  }

  /**
   * The same with billing on, against its account's plan and its member's cap (billing-limits.ts). A create that took no volume
   * yet recycles for it once it is let go, as it would have at the call. One held for a session that has ended is stopped, never
   * let go, and one whose hold is new or another is told to its session.
   */
  private async heldByPlanInQueue(row: ManagedSandbox): Promise<boolean> {
    const at = this.now();
    const checked = await inSandboxAccount(this.prisma, row.accountId, async (tx) => {
      const fresh = await tx.managedSandbox.findFirst({
        where: { id: row.id, state: 'QUEUED' }, include: { routes: LIVE_ROUTE, runsForSession: { select: SESSION_END_SELECT } },
      });
      if (!fresh) return { held: false };
      const { accountId, runActorId, allowanceHold: before } = fresh;
      if (before !== null && sessionStopsSandbox(fresh)) return { held: true, sessionEnded: true };
      // While limits are only recorded, this request's record was written when it was asked for, unless it was held then.
      const limit = await limitOf(tx, { accountId, asked: fresh.kind, cpu: fresh.cpu, sandboxId: fresh.id, runActorId, at }, before === null);
      if (limit?.reason === 'OVER_PLAN') return { held: true, tooLarge: limit };
      if (limit) {
        if (before !== limit.reason || fresh.queueCause !== 'QUOTA') {
          await this.move(tx, fresh, { allowanceHold: limit.reason, queueCause: 'QUOTA', queueEmptyRefusedAt: null });
        }
        return { held: true, tell: before !== limit.reason };
      }
      if (before === null) return { held: false };
      const recycled = fresh.queuedFrom === 'RESOLVING' ? await recycleAtKeptLimit(tx, fresh, this.keptLimit, at) : null;
      await this.move(tx, fresh, { allowanceHold: null });
      return { held: false, recycled };
    });
    if (checked.sessionEnded) await this.stop(row.accountId, row.id, 'SESSION_ENDED');
    if (checked.tooLarge) await this.endQueued(row, limitRefusal(checked.tooLarge, `${PLAN_LIMIT}: a sandbox of ${coresText(row.cpu)} cannot start here`).message);
    if (checked.tell) await this.tell(row.id, 'QUEUED');
    if (checked.recycled) await this.dropRecycled(checked.recycled);
    return checked.held;
  }

  /**
   * A queued Android or Windows sandbox the pass went by waits for its canary and no longer for the room or the slot it
   * was refused, so it holds back no request of another kind until it is tried again (`queuedAheadNoLarger`).
   */
  private async behindItsCanary(row: ManagedSandbox): Promise<void> {
    if (row.queueCause !== 'BEHIND') await this.transition(row, { queueCause: 'BEHIND' });
  }

  /**
   * Ask Kubernetes for the object a queued sandbox waits for, under the name its row expects (§16.3). `room`: it was
   * given, or was already there, and the row went back to the state it left. `place`: the row was queued at the call
   * and has nothing to ask for yet, so it went back to RESOLVING. `none`: refused, or not to be asked for yet.
   * `no-slot`: an Android or Windows one, and no KVM slot is free, so no Pod was asked for.
   */
  private async tryQueued(row: ManagedSandbox): Promise<'room' | 'none' | 'place' | 'no-slot'> {
    const from = row.queuedFrom;
    if (from === 'RESOLVING' || from === null) return (await this.dequeue(row)) ? 'place' : 'none';
    if (from === 'PROVISIONING') {
      if (!row.pvcName) return 'none';
      if (!(await this.kube.persistentVolumeClaims.get(row.pvcName))) {
        try {
          await this.kube.persistentVolumeClaims.create(this.claimOf(row));
        } catch (error) {
          if (quotaRefused(error)) {
            if (row.queueCause !== 'QUOTA') await this.transition(row, { queueCause: 'QUOTA' });
            await this.makeRoom(row, error);
            return 'none';
          }
          if (!(error instanceof KubeApiError && error.status === 409)) throw error;
        }
      }
      return (await this.dequeue(row)) ? 'room' : 'none';
    }
    const unpacking = from === 'UNPACKING';
    const name = unpacking ? sandboxUnpackPodName(row.id) : sandboxRunPodName(row.id);
    const expected = unpacking ? buildSandboxUnpackPod(row, this.sandbox) : this.runPod(row);
    let pod = await this.kube.pods.get(name);
    // The handover case (§16.3): a Pod already there moves the row only if the scheduler has not been refusing it
    // for 30 seconds; if it has, it is deleted as a step deletes one, the row stays queued, and it is a refusal (§16.11).
    if (pod && unschedulableAt(pod, this.now())) {
      await this.deletePod(pod, 0);
      await this.transition(row, { queueCause: 'SCHEDULER', queueEmptyRefusedAt: null });
      this.log.warn(`sandbox ${row.id}: the scheduler could not place its ${name} Pod while it was queued; it stays queued: ${schedulerMessage(pod)}`);
      return 'none';
    }
    if (!unpacking) {
      // As `start` does before it makes a run Pod: the unpack Pod is done with the volume, an earlier run Pod is gone,
      // and a wake's old attachment has been released. Until then there is nothing to ask for.
      const unpackPod = isEphemeralSandbox(row.kind) ? null : await this.kube.pods.get(sandboxUnpackPodName(row.id));
      if (unpackPod) {
        await this.deletePod(unpackPod, 0);
        return 'none';
      }
      if (pod && (pod.metadata.deletionTimestamp || !sameResources(pod, expected))) {
        await this.deletePod(pod, 0);
        return 'none';
      }
      if (!pod && from === 'WAKING') {
        const held = await this.attachmentsOf(row);
        // Its volume is gone: WAKING is where that is said.
        if (held === null) return (await this.dequeue(row)) ? 'room' : 'none';
        if (held.length > 0) return 'none';
        if ((await this.growVolume(row, true)) !== 'ready') return 'none';
        if (row.podName !== name && !(await this.transition(row, { podName: name }))) return 'none';
      }
    }
    if (!pod) {
      if (!(await this.hasSlot(row))) {
        if (row.queueCause !== 'SCHEDULER' || row.queueEmptyRefusedAt) await this.transition(row, { queueCause: 'SCHEDULER', queueEmptyRefusedAt: null });
        return 'no-slot';
      }
      try {
        pod = await this.kube.pods.create(expected);
      } catch (error) {
        if (quotaRefused(error)) {
          await this.refusedAgain(row);
          return 'none';
        }
        if (error instanceof KubeApiError && error.status === 409) {
          pod = await this.kube.pods.get(name);
        } else if (error instanceof KubeApiError && error.status < 500 && error.status !== 429) {
          this.log.warn(`sandbox ${row.id}: Kubernetes refused its ${name} Pod while it is queued (${error.message})`);
          return 'none';
        } else {
          throw error;
        }
      }
    }
    if (await this.dequeue(row)) return 'room';
    // The row left the queue another way while its Pod was being made. A stopped or cancelled sandbox expects no Pod,
    // and nothing else would delete this one before the sweep's grace; any other state takes its own step with the Pod.
    const after = await this.prisma.managedSandbox.findUnique({ where: { id: row.id }, select: { state: true } });
    if (pod && (after?.state === 'STOPPED' || after?.state === 'CANCELLED')) await this.deletePod(pod, 0);
    return 'none';
  }

  /**
   * A queued request was refused its Pod by the quota again, which is now why it waits (QUOTA). With no other Pod of
   * the deployment in the namespace, and refused in the same condition at least 30 seconds before, it cannot fit and
   * ends at once (§16.4): the first such refusal may be the quota still counting a Pod that has just gone. Any other
   * outcome clears the mark, an unschedulable Pod included: cannot-fit is the quota's rule alone (§16.11).
   */
  private async refusedAgain(row: ManagedSandbox): Promise<void> {
    const now = this.now();
    if (!(await this.aloneInNamespace())) {
      if (row.queueEmptyRefusedAt || row.queueCause !== 'QUOTA') await this.transition(row, { queueEmptyRefusedAt: null, queueCause: 'QUOTA' });
      return;
    }
    if (!row.queueEmptyRefusedAt) {
      await this.transition(row, { queueEmptyRefusedAt: now, queueCause: 'QUOTA' });
      return;
    }
    if (now.getTime() - row.queueEmptyRefusedAt.getTime() >= SANDBOX_QUEUE_CANNOT_FIT_AFTER_MS) await this.endQueued(row);
    else if (row.queueCause !== 'QUOTA') await this.transition(row, { queueCause: 'QUOTA' });
  }

  /**
   * The pass lease, taken with one conditional UPDATE: a pass is due and no lease is live. Taking it also makes the
   * next pass due 30 seconds on, which is what finds room no Orbit event announced.
   */
  private async takePassLease(): Promise<boolean> {
    const now = this.now();
    const { count } = await this.prisma.managedSandboxQueue.updateMany({
      where: { deploymentId: this.deploymentId, retryAt: { lte: now }, OR: [{ passLeaseUntil: null }, { passLeaseUntil: { lte: now } }] },
      data: { passLeaseUntil: new Date(now.getTime() + SANDBOX_QUEUE_LEASE_MS), passBy: this.passId, retryAt: new Date(now.getTime() + SANDBOX_QUEUE_PASS_EVERY_MS) },
    });
    return count === 1;
  }

  /** Renewed before each request; false when the lease ran out and may be another apiserver's, which ends this pass. */
  private async renewPassLease(): Promise<boolean> {
    const now = this.now();
    const { count } = await this.prisma.managedSandboxQueue.updateMany({
      where: { deploymentId: this.deploymentId, passBy: this.passId, passLeaseUntil: { gt: now } },
      data: { passLeaseUntil: new Date(now.getTime() + SANDBOX_QUEUE_LEASE_MS) },
    });
    return count === 1;
  }

  /** The pass is over. After a real refusal of this apiserver's readiness, a pass is due at once for another apiserver. */
  private async clearPassLease(retryNow: boolean): Promise<void> {
    await this.prisma.managedSandboxQueue.updateMany({
      where: { deploymentId: this.deploymentId, passBy: this.passId },
      data: { passLeaseUntil: null, passBy: null, ...(retryNow ? { retryAt: this.now() } : {}) },
    });
  }

  /** `work`, the canary of a pass, with the lease kept live while it runs: a canary may take longer than one lease. */
  private async holdingPassLease<T>(work: Promise<T>): Promise<T> {
    const timer = setInterval(() => void this.renewPassLease().catch(() => undefined), SANDBOX_QUEUE_LEASE_MS / 3);
    timer.unref();
    try {
      return await work;
    } finally {
      clearInterval(timer);
    }
  }

  /** SEEDING ends: RUNNING, and the seed's failure, if any, recorded where the session reads it (§6). */
  private async endSeed(row: ManagedSandbox, failure: string | null): Promise<void> {
    if (!(await this.transition(row, { state: 'RUNNING', seedFailure: failure, stateDeadlineAt: null }))) return;
    await this.previews.restore(row.id);
    await this.tell(row.id, 'RUNNING');
  }

  /** `onEvent`, with the row as it is now; what it does never fails the step that moved the sandbox. */
  private async tell(sandboxId: string, event: SandboxEvent): Promise<void> {
    try {
      const row = await this.prisma.managedSandbox.findUnique({ where: { id: sandboxId } });
      if (row && !(await wokenByOwner(this.prisma, row))) this.onEvent(row, event);
    } catch (error) {
      this.untold.set(sandboxId, { event, since: this.now() });
      this.log.error(`sandbox ${sandboxId}: its ${event} notice was not sent, tried again next minute: ${(error as Error).message}`);
    }
  }

  /**
   * Refused while the switch is off or the runtime is not ready (§3). `noRoom`: this apiserver's canary is waiting
   * for room, which is no room for any sandbox either, so the request is queued at the call (§16.6).
   */
  private async mayStart(): Promise<{ noRoom: boolean }> {
    if (!this.enabled) throw new NotFoundException({ code: SANDBOXES_OFF, message: 'This Orbit server has no sandboxes.' });
    const refusal = await this.readiness?.refusal();
    if (refusal) throw new ServiceUnavailableException(refusal);
    return { noRoom: this.readiness?.waitingForRoom?.() ?? false };
  }

  /** A change of one sandbox in the account's transaction, if it is still in the state it was read in. */
  private async transition(row: ManagedSandbox, data: Prisma.ManagedSandboxUpdateManyMutationInput): Promise<boolean> {
    const moved = await inSandboxAccount(this.prisma, row.accountId, (tx) => this.move(tx, row, data));
    if (moved) this.waiting.delete(row.id);
    return moved;
  }

  /** The compare-and-set every change is: on the row's id and the state it was read in. */
  private async move(
    tx: Prisma.TransactionClient,
    row: Pick<ManagedSandbox, 'id' | 'state'>,
    data: Prisma.ManagedSandboxUpdateManyMutationInput,
    also: Prisma.ManagedSandboxWhereInput = {},
  ): Promise<boolean> {
    const { count } = await tx.managedSandbox.updateMany({ where: { ...also, id: row.id, state: row.state }, data });
    return count === 1;
  }

  /** The sandbox's commands still recorded as running end with it: their processes are gone (§8, §10). */
  private async endExecs(tx: Prisma.TransactionClient, sandboxId: string, state: ManagedSandboxExecState, now: Date): Promise<void> {
    await tx.managedSandboxExec.updateMany({ where: { sandboxId, state: 'RUNNING' }, data: { state, endedAt: now, attachedCount: 0 } });
  }

  // ---- Kubernetes ------------------------------------------------------------------------------------------------

  /** The sandbox's volume (§4.2): `diskGiB` of the sandbox StorageClass, labelled with the sandbox and the deployment. */
  private claimOf(row: ManagedSandbox): PersistentVolumeClaim {
    if (!row.pvcName) throw new Error('An ephemeral sandbox cannot request a volume.');
    return {
      apiVersion: 'v1',
      kind: 'PersistentVolumeClaim',
      metadata: { name: row.pvcName, namespace: this.kube.namespace, labels: this.labelsOf(row) },
      spec: {
        accessModes: ['ReadWriteOnce'],
        storageClassName: this.sandbox.storageClass,
        volumeMode: 'Filesystem',
        resources: { requests: { storage: `${row.diskGiB}Gi` } },
      },
    };
  }

  private labelsOf(row: ManagedSandbox): Record<string, string> {
    return { 'app.kubernetes.io/name': SANDBOX_APP_LABEL_VALUE, [SANDBOX_DEPLOYMENT_LABEL]: this.deploymentId, [SANDBOX_ID_LABEL]: row.id };
  }

  /** Whether an object carries this sandbox's and this deployment's labels. */
  private ours(meta: KubeObjectMeta, row: ManagedSandbox): boolean {
    return meta.labels?.[SANDBOX_ID_LABEL] === row.id && meta.labels?.[SANDBOX_DEPLOYMENT_LABEL] === this.deploymentId;
  }

  /**
   * Create a Pod the row expects; one already there is read back. Behind an earlier, no larger request queued for
   * compute, the sandbox joins the queue without asking (the gate, §16.2); so does an Android or Windows one while no
   * KVM slot is free (§16.11). Refused by the namespace's ResourceQuota, it joins it too (`refusedRoom`); refused
   * otherwise, the refusal is what the state waits on.
   */
  private async createPod(row: ManagedSandbox, pod: Pod): Promise<Pod | null> {
    if (await this.gated(row, 'compute')) {
      await this.enqueue(row, { cause: 'BEHIND' });
      return null;
    }
    if (!(await this.hasSlot(row))) {
      if (await this.enqueue(row, { cause: 'SCHEDULER' })) this.log.warn(`sandbox ${row.id}: no KVM slot is free for its ${pod.metadata.name} Pod (${row.state}); it is queued for room`);
      return null;
    }
    try {
      return await this.kube.pods.create(pod);
    } catch (error) {
      if (error instanceof KubeApiError && error.status === 409) return this.kube.pods.get(pod.metadata.name);
      if (quotaRefused(error)) {
        // Two apiservers may step one row at once: the Pod the other has just made under this name is what the quota
        // counted, and it is this sandbox's. Only a name that is still free was refused for want of room.
        const there = await this.kube.pods.get(pod.metadata.name);
        if (there) return there;
        await this.refusedRoom(row, `its ${pod.metadata.name} Pod`, error, true);
        return null;
      }
      if (error instanceof KubeApiError && error.status < 500 && error.status !== 429) {
        this.waiting.set(row.id, `Kubernetes refused its ${pod.metadata.name} Pod (${error.message})`);
        return null;
      }
      throw error;
    }
  }

  private async deletePod(pod: Pod, gracePeriodSeconds: number, pods: Pick<SandboxKubeClient['pods'], 'delete'> = this.kube.pods): Promise<void> {
    try {
      await pods.delete(pod.metadata.name, { uid: pod.metadata.uid, gracePeriodSeconds });
    } catch (error) {
      // A successor under the same name is not this one to delete.
      if (!(error instanceof KubeApiError && error.status === 409)) throw error;
    }
  }

  /**
   * Delete the volume, and give back its disk in the account's transaction that records it, once the API server
   * has accepted the deletion; the claim's StorageClass deletes the RBD image with it (§4.2). A claim under the name
   * that is not this sandbox's is left alone and reported: it may be someone's data (§6).
   */
  private async dropVolume(row: ManagedSandbox): Promise<void> {
    if (!row.pvcName) return;
    const claim = await this.kube.persistentVolumeClaims.get(row.pvcName);
    if (claim && this.ours(claim.metadata, row)) {
      await this.kube.persistentVolumeClaims.delete(row.pvcName, { uid: claim.metadata.uid });
    } else if (claim) {
      this.log.error(`sandbox ${row.id}: the volume named ${row.pvcName} is not this sandbox's; it is left in place`);
    }
    await inSandboxAccount(this.prisma, row.accountId, (tx) => releaseSandboxDisk(tx, row.id, this.now()));
  }

  /** The VolumeAttachments of the sandbox's volume; null when it has no volume of its own any more. */
  private async attachmentsOf(row: ManagedSandbox): Promise<string[] | null> {
    if (!row.pvcName) return null;
    const claim = await this.kube.persistentVolumeClaims.get(row.pvcName);
    if (!claim || !this.ours(claim.metadata, row)) return null;
    const volume = claim.spec.volumeName;
    if (!volume) return [];
    return (await this.kube.listVolumeAttachments()).filter((va) => va.spec.source.persistentVolumeName === volume).map((va) => va.metadata.name);
  }

  /**
   * A wake that grew the sandbox's disk (S26, managed-sandbox-capacity.ts `grownDisk`): its claim's requested storage is
   * raised to `diskGiB` before the run Pod mounts it. The CSI resizer grows the RBD image, and the kubelet grows the XFS
   * filesystem when the Pod mounts the volume. A claim already as large is `ready` with nothing asked; one smaller is
   * patched, and `ready` once the API server has taken the patch. Refused by the namespace's quota (no room for the extra disk), the wake
   * is queued for room as a refused Pod would be (QUOTA, §16.1), its volume kept at the size it had: a queue pass asks
   * again before it makes the Pod (`tryQueued`), and no stopped sandbox is deleted to make room for a growth. From the
   * queue, `queued`, the refusal only marks why it waits. Any other refusal is thrown, and the step is tried again.
   */
  private async growVolume(row: ManagedSandbox, queued = false): Promise<'ready' | 'refused'> {
    if (!row.pvcName || row.diskGiB <= 0) return 'ready';
    const claim = await this.kube.persistentVolumeClaims.get(row.pvcName);
    if (!claim || !this.ours(claim.metadata, row)) return 'ready';
    const asked = gibOf(claim.spec.resources?.requests?.storage);
    if (asked === null || asked >= row.diskGiB) return 'ready';
    try {
      await this.kube.growPersistentVolumeClaim(row.pvcName, claim.metadata.uid!, `${row.diskGiB}Gi`);
    } catch (error) {
      if (!quotaRefused(error)) throw error;
      if (queued) {
        if (row.queueCause !== 'QUOTA') await this.transition(row, { queueCause: 'QUOTA', queueEmptyRefusedAt: null });
      } else {
        await this.refusedRoom(row, `its volume's growth from ${asked} GiB to ${row.diskGiB} GiB`, error, false);
      }
      return 'refused';
    }
    this.log.log(`sandbox ${row.id}: its volume ${row.pvcName} asked to grow from ${asked} GiB to ${row.diskGiB} GiB for its wake`);
    return 'ready';
  }

  /** The supervisor's own state, from `ctl status` (T4): `confined` once it accepts commands. */
  private async supervisorState(row: Pick<ManagedSandbox, 'id' | 'kind' | 'macHost'>): Promise<string> {
    const status = await this.supervisorStatus(this.runNameOf(row), row.kind, row.macHost);
    return typeof status === 'string' ? status : status.state;
  }

  /**
   * What the run Pod's supervisor says of itself (`ctl status`, T4): its state and the probe targets its re-probes
   * reached. A string: why it could not be read, which proves nothing either way. A macOS machine's guest agent answers
   * for itself, and only while its Mac holds it ready; its re-probes are the Mac's, which ends the machine on a breach.
   */
  async supervisorStatus(podName: string, kind: ManagedSandbox['kind'] = 'LINUX', macHost: string | null = null): Promise<SupervisorStatus | string> {
    const out: Buffer[] = [];
    let exec: KubeExec;
    try {
      const [container, init] = kind === 'ANDROID' ? ['emulator', '/.orbit/orbit-emu-init'] : kind === 'WINDOWS' ? [WINDOWS_CONTAINER, WINDOWS_INIT] : [undefined, SANDBOX_INIT];
      const onStdout = (chunk: Buffer) => out.push(chunk);
      exec = kind === 'MACOS' ? await this.macs.exec(macHost, podName, { command: ['status'], onStdout })
        : await this.kube.exec(podName, { ...(container && { container }), command: [init, 'ctl', 'status'], onStdout });
    } catch (error) {
      return `ctl status could not be run: ${(error as Error).message}`;
    }
    const timer = setTimeout(() => exec.close(), STATUS_TIMEOUT_MS);
    timer.unref();
    try {
      const { exitCode } = await exec.done;
      if (exitCode !== 0) return `ctl status exited ${exitCode}`;
      const status = JSON.parse(Buffer.concat(out).toString('utf8')) as { ready?: unknown; state?: unknown; breaches?: unknown; commandsRunning?: unknown; commands?: unknown; mounts?: unknown; ingress?: { ports?: unknown }; lastIngressAt?: { owner?: unknown }; disk?: { usedBytes?: unknown; totalBytes?: unknown } };
      if (kind === 'MACOS') {
        status.state = 'confined';
        status.commandsRunning = Array.isArray(status.commands) ? status.commands.filter((c) => (c as { state?: unknown })?.state === 'running').length : 0;
      } else if (isEphemeralSandbox(kind)) status.state = status.ready === true ? 'confined' : 'booting';
      if (typeof status.state !== 'string') return 'ctl status named no state';
      const breaches = Array.isArray(status.breaches)
        ? status.breaches.filter((b): b is { target: string; at?: string } => typeof (b as { target?: unknown })?.target === 'string')
        : [];
      const commands = Array.isArray(status.commands) ? (status.commands as Array<{ attached?: unknown }>) : [];
      const ownerIngressAt = typeof status.lastIngressAt?.owner === 'string' ? new Date(status.lastIngressAt.owner) : null;
      return {
        state: status.state,
        breaches,
        commandsRunning: typeof status.commandsRunning === 'number' ? status.commandsRunning : 0,
        attached: commands.reduce((n, c) => n + (typeof c.attached === 'number' ? c.attached : 0), 0),
        mounts: supervisorMounts(status),
        ingressPorts: Array.isArray(status.ingress?.ports) ? status.ingress.ports.filter((port): port is number => Number.isInteger(port)) : [],
        ownerIngressAt: ownerIngressAt && !Number.isNaN(ownerIngressAt.getTime()) ? ownerIngressAt : null,
        ...(typeof status.disk?.usedBytes === 'number' && typeof status.disk.totalBytes === 'number'
          ? { disk: { usedBytes: status.disk.usedBytes, totalBytes: status.disk.totalBytes } }
          : {}),
      };
    } catch (error) {
      return `ctl status: ${(error as Error).message}`;
    } finally {
      clearTimeout(timer);
    }
  }

  // ---- words -----------------------------------------------------------------------------------------------------

  /**
   * A deadline's failure: the state, its deadline and its allowance, and why. A state that waited on its Pod quotes
   * Kubernetes' reason, read now by whichever apiserver writes the failure (§16.12); one that waited on a step of
   * Orbit's own keeps what it last waited on.
   */
  private async deadlineFailure(row: ManagedSandbox): Promise<string> {
    const allowance = deadlineOf(this.deadlines, row.state as DeadlineState, new Date(0), { imageBytes: row.imageSizeBytes }).getTime();
    const sized = row.state === 'UNPACKING' ? ` for ${megabytes(row.imageSizeBytes)} of compressed image` : '';
    let why: string | null = null;
    try {
      why = await this.deadlineClause(row);
    } catch (error) {
      this.log.error(`sandbox ${row.id}: Kubernetes could not be asked why ${row.state} did not finish: ${(error as Error).message}`);
    }
    const last = this.waiting.get(row.id);
    why ??= last ? `it was ${last}` : null;
    return `${row.state} did not finish within its deadline of ${spokenDuration(allowance)}${sized}, at ${row.stateDeadlineAt!.toISOString()}${why ? `: ${why}` : ''}.`;
  }

  /**
   * Why UNPACKING, STARTING or WAKING did not finish (§16.12): the clause of its failure, or null for another state.
   * Where the state waited on a step of Orbit's own (the unpack Pod or an earlier run Pod to go, the volume's previous
   * attachment, the copy, the supervisor), the clause is that step's own words; where it waited on its Pod, it quotes
   * Kubernetes.
   */
  private async deadlineClause(row: ManagedSandbox): Promise<string | null> {
    if (row.state !== 'UNPACKING' && row.state !== 'STARTING' && row.state !== 'WAKING') return null;
    // A Mac says why it made no machine in the create's own answer.
    if (row.kind === 'MACOS') return null;
    const unpacking = row.state === 'UNPACKING';
    if (!unpacking && !isEphemeralSandbox(row.kind) && (await this.kube.pods.get(sandboxUnpackPodName(row.id)))) return 'it was waiting for the unpack Pod to go';
    const expected = unpacking ? buildSandboxUnpackPod(row, this.sandbox) : this.runPod(row);
    const pod = await this.kube.pods.get(expected.metadata.name);
    if (pod && (pod.metadata.deletionTimestamp || (!unpacking && !sameResources(pod, expected)))) {
      return unpacking ? 'it was waiting for its unpack Pod to go' : 'it was waiting for an earlier run Pod to go';
    }
    if (!pod) {
      if (row.state === 'WAKING') {
        const held = await this.attachmentsOf(row);
        if (held && held.length > 0) return `it was waiting for its volume's previous attachment to go (${held.join(', ')})`;
      }
      return this.noPodClause(row, expected);
    }
    const clause = await this.podClause(row, pod);
    if (clause) return clause;
    // A container runs: the copy, or the supervisor proving its egress, is Orbit's own step.
    return `it was ${this.waiting.get(row.id) ?? (unpacking ? 'copying its image onto the volume' : 'waiting for its supervisor to accept commands')}`;
  }

  /**
   * §16.12's first step: no Pod. If Kubernetes refuses to make it for a reason other than the quota, as a dry run of it
   * shows now, its answer; otherwise it was simply not there.
   */
  private async noPodClause(row: ManagedSandbox, expected: Pod): Promise<string> {
    try {
      await this.kube.pods.create(expected, { dryRun: true });
    } catch (error) {
      if (!quotaRefused(error) && error instanceof KubeApiError && error.status !== 409 && error.status < 500) {
        return `Kubernetes refused its Pod: ${quoteKubernetes(undefined, error.message, this.stuckContext(row, []))}`;
      }
    }
    return 'its Pod was not there';
  }

  /**
   * Kubernetes' reason `pod` has not started (§16.12, steps 2 to 4): the scheduler's condition, a container's waiting
   * reason, or the Pod's latest event. Null when a container runs, which is a step of Orbit's.
   */
  private async podClause(row: ManagedSandbox, pod: Pod): Promise<string | null> {
    const context = this.stuckContext(row, [pod.spec.nodeName ?? '']);
    const read = readStuckPod(pod, context);
    if (read.kind === 'kubernetes') return read.clause;
    if (read.kind === 'running') return null;
    return eventClause(await this.podEvents(row, read.uid), context);
  }

  /** The Pod's events (`events: list`, §4.1): null when the list is refused or fails, which the failure does not wait on. */
  private async podEvents(row: ManagedSandbox, uid: string): Promise<KubeEvent[] | null> {
    if (!uid) return [];
    try {
      return await this.kube.listEvents(`involvedObject.uid=${uid}`);
    } catch (error) {
      this.log.error(`sandbox ${row.id}: its Pod's events could not be read, so its failure says Kubernetes gave no reason: ${(error as Error).message}`);
      return null;
    }
  }

  /** What the cleaning of a quote keeps and takes out for this sandbox (§16.12). */
  private stuckContext(row: ManagedSandbox, nodeNames: string[]): StuckReasonContext {
    return { imageRef: row.imageRef, imageDigest: row.imageDigest, defaultImage: this.sandbox.defaultImage.image, nodeNames };
  }

  /** Why a seed ended at its deadline: it stalled, or it ran past its cap. */
  private seedTimeout(row: ManagedSandbox, now: Date): string {
    const capMs = this.deadlines.seeding.capSeconds * 1000;
    // A copy of the whole checkout crosses the same link the seed just stalled on; a mount fetches only what is read.
    const next = isMachine(row.kind)
      ? 'The sandbox is running: copy what you need in with orbit sandbox cp.'
      : 'The sandbox is running: mount this session\'s worktree with sandbox_mount, which reads files as they are needed '
        + '(not from a Mac), or copy what you need in with orbit sandbox cp.';
    if (row.runStartedAt && now.getTime() >= row.runStartedAt.getTime() + capMs) {
      return `The seed did not finish within ${spokenDuration(capMs)} of the sandbox's start. ${next}`;
    }
    return `The seed stalled: no byte of it arrived for ${spokenDuration(this.deadlines.seeding.stallSeconds * 1000)}. ${next}`;
  }
}

/**
 * `work`, or RegistryUnavailable once `deadline` has passed. The registry is the agent's choice, and one that answers
 * slowly or never holds no worker lane past its sandbox's RESOLVING deadline, which the next step then enforces.
 */
function beforeDeadline<T>(work: Promise<T>, deadline: Date | null, now: Date): Promise<T> {
  if (!deadline) return work;
  work.catch(() => undefined); // an answer after the deadline is dropped, never left unhandled
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new RegistryUnavailable("no answer before RESOLVING's deadline")), Math.max(0, deadline.getTime() - now.getTime()));
    timer.unref();
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * How long a queued request has waited in all, were it to leave the queue at `now`: what it waited before, and this
 * time in the queue. A time in the queue counts as at least a millisecond, so a request that has been queued reads as
 * one whatever the clock (`queuedMs` above 0 is how a return to the queue, and a run after a wait, are told).
 */
function waitedMs(row: Pick<ManagedSandbox, 'queuedMs' | 'queuedAt'>, now: Date): number {
  return row.queuedMs + Math.max(1, now.getTime() - (row.queuedAt ?? now).getTime());
}

/** A TTL the call asked for, or §6's default; refused outside 1 minute to 8 hours. */
function checkedTtl(minutes: number | undefined): number {
  const ttl = minutes ?? SANDBOX_TTL_DEFAULT_MINUTES;
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > SANDBOX_TTL_MAX_MINUTES) {
    throw new BadRequestException({
      code: SANDBOX_TTL_INVALID,
      message: `A sandbox's TTL is a whole number of minutes from 1 to ${SANDBOX_TTL_MAX_MINUTES}; ${String(minutes)} was asked for.`,
    });
  }
  return ttl;
}

/** A LOST stop's failure when its run Pod was not there to say anything. */
const RUN_POD_GONE = 'Its run Pod is gone: it was deleted, or its node was lost.';
/** The same for a macOS machine, which its Mac no longer has, or which went with its Mac. */
const MACHINE_GONE = 'Its machine is gone: its Mac restarted or stopped answering.';
const MACOS_OWNER_ONLY = "macOS sandboxes are available only to this server's owner.";
/** A LOST stop's failure when a reset did not bring the machine back ready before its deadline. */
const RESET_NOT_READY = 'Its reset did not bring it back ready before its deadline.';

/** How a running command ends when its sandbox stops for `reason`. */
function execEndOf(reason: ManagedSandboxStopReason | null): ManagedSandboxExecState {
  if (reason === 'OUT_OF_MEMORY') return 'OUT_OF_MEMORY';
  if (reason === 'LOST') return 'LOST';
  return 'KILLED';
}

/** The stop a delete or a purge makes of a running sandbox. */
function stopReasonOfPurge(reason: ManagedSandboxPurgeReason): ManagedSandboxStopReason {
  if (reason === 'OWNER') return 'OWNER';
  if (reason === 'ACCOUNT_DELETED') return 'ACCOUNT_DISABLED';
  return 'AGENT';
}

/** Whether the kubelet ended one of the Pod's containers for reaching its memory limit. */
export function oomKilled(pod: Pod): boolean {
  const all = [...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])];
  return pod.status?.reason === 'OOMKilled' || all.some((c) => c.state?.terminated?.reason === 'OOMKilled');
}

/** How long a run Pod's node may go without reporting before its sandbox is LOST: Kubernetes' own wait before it evicts. */
export const NODE_LOST_AFTER_MS = 300_000;

/**
 * When the node controller marked a Pod not ready because its node stopped reporting, or null. It sets only the Pod's
 * Ready condition False and leaves ContainersReady as the kubelet last said it; a kubelet that takes a container down
 * sets both, and a sandbox Pod has no readiness probe or gate to set Ready alone.
 */
export function nodeLostAt(pod: Pod): Date | null {
  const conditions = pod.status?.conditions ?? [];
  const ready = conditions.find((c) => c.type === 'Ready');
  if (ready?.status !== 'False' || conditions.find((c) => c.type === 'ContainersReady')?.status !== 'True') return null;
  const at = Date.parse(ready.lastTransitionTime ?? '');
  return Number.isNaN(at) ? null : new Date(at);
}

/**
 * When a run Pod that ended by itself stopped serving: the earliest of the last of its containers' recorded ends, the
 * moment its deletion takes effect, and the moment its node was marked unreachable. A time Kubernetes does not give,
 * or one outside the run (before `runStartedAt` or after `now`, as a skewed clock would give), is not taken; with none
 * left it is `now`, the moment the end was seen.
 */
export function podEndedAt(pod: Pod, runStartedAt: Date | null, now: Date): Date {
  const ends = (pod.status?.containerStatuses ?? []).map((c) => c.state?.terminated?.finishedAt);
  const ended = pod.status?.phase === 'Succeeded' || pod.status?.phase === 'Failed';
  const candidates = [
    ended && ends.length > 0 && ends.every(Boolean) ? Math.max(...ends.map((end) => Date.parse(end!))) : NaN,
    Date.parse(pod.metadata.deletionTimestamp ?? ''),
    nodeLostAt(pod)?.getTime() ?? NaN,
  ].filter((at) => !Number.isNaN(at) && at <= now.getTime() && (!runStartedAt || at >= runStartedAt.getTime()));
  return candidates.length > 0 ? new Date(Math.min(...candidates)) : now;
}

/** What a Pod that ended said of itself: the exit, the reason and the termination message. */
function podFailure(pod: Pod, what: string): string {
  const all = [...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])];
  const ended = all.map((c) => c.state?.terminated).find((t) => t && (t.exitCode !== 0 || t.message));
  const parts = [
    ended?.exitCode !== undefined ? `exit ${ended.exitCode}` : null,
    ended?.reason ?? pod.status?.reason ?? null,
  ].filter(Boolean);
  const message = (ended?.message ?? pod.status?.message ?? '').trim();
  return `${what} ended${parts.length ? ` (${parts.join(', ')})` : ''}${message ? `: ${message}` : '.'}`.replace(/([^.])$/, '$1.');
}

/** Windows and macOS: a machine whose supervisor ends it with a reason of its own. */
function isMachine(kind: ManagedSandbox['kind']): boolean {
  return kind === 'WINDOWS' || kind === 'MACOS';
}

/**
 * A machine's supervisor's own words (docs/windows-sandbox-design.md §6): one bounded `{"reason","message"}` in its
 * termination log, read from the `vm` container; a Mac's channel says the same of a macOS machine. Null when it wrote
 * none, as when the kubelet killed it.
 */
function machineTermination(pod: Pod): { reason: string; message: string } | null {
  const ended = pod.status?.containerStatuses?.find((c) => c.name === WINDOWS_CONTAINER || c.name === MAC_CONTAINER)?.state?.terminated;
  try {
    const parsed = JSON.parse(ended?.message ?? '') as { reason?: unknown; message?: unknown };
    if (typeof parsed.reason === 'string' && /^[A-Z_]{1,40}$/.test(parsed.reason)) {
      return { reason: parsed.reason, message: typeof parsed.message === 'string' ? parsed.message.slice(0, 2000) : '' };
    }
  } catch { /* not the supervisor's record */ }
  return null;
}

function machineReason(pod: Pod): string | null {
  return machineTermination(pod)?.reason ?? null;
}

/** A machine's end, in English: its watchdog's reason and message, or what Kubernetes said of the Pod. */
function machineFailure(pod: Pod, kind: ManagedSandbox['kind']): string {
  const who = kind === 'MACOS' ? 'The macOS supervisor' : 'The Windows supervisor';
  const said = machineTermination(pod);
  if (!said) return podFailure(pod, who);
  return `${who} ended: ${said.reason}${said.message ? `: ${said.message}` : '.'}`.replace(/([^.])$/, '$1.');
}

/** A Pod's phase and what its containers wait on, for a person reading why a state waited. */
function describePod(pod: Pod): string {
  const waits = [...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])]
    .map((c) => (c.state?.waiting?.reason ? `${c.name} ${c.state.waiting.reason}` : c.state?.terminated ? `${c.name} exited ${c.state.terminated.exitCode ?? '?'}${c.state.terminated.reason ? ` ${c.state.terminated.reason}` : ''}` : null))
    .filter(Boolean);
  return `${pod.status?.phase ?? 'no phase'}${pod.metadata.deletionTimestamp ? ', being deleted' : ''}${waits.length ? `, ${waits.join(', ')}` : ''}`;
}

/** Whether a stored Pod asks for what the row's reservation says now: a wake may have changed its size. */
function sameResources(pod: Pod, expected: Pod): boolean {
  const resources = (p: Pod) => JSON.stringify(sortedKeys((p.spec.containers as Array<{ resources?: unknown }> | undefined)?.map((c) => c.resources) ?? []));
  return resources(pod) === resources(expected);
}

/** A JSON value with every object's keys in order, so two the API server wrote in different orders compare equal. */
function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortedKeys((value as Record<string, unknown>)[key])]));
  }
  return value;
}

function megabytes(bytes: bigint | number | null): string {
  return `${Math.round(Number(bytes ?? 0) / 1_000_000)} MB`;
}
