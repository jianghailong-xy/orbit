/**
 * The managed runner contract the server and the three clients share
 * (docs/managed-runner-design.md, "Server and three client interfaces").
 *
 * The feature is off unless the server sets ORBIT_MANAGED_RUNNERS_ENABLED=true. A client reads
 * `GET /api/auth/capabilities` first: a missing `managedRunners` member, a 404 from a server that
 * predates it, `enabled: false` or a contract version it does not know all mean no managed UI.
 */

/** The contract version this file describes. A client that knows another shows no managed UI. */
export const MANAGED_RUNNER_CONTRACT_VERSION = 1;

/**
 * The refusal of a managed runner write while the feature is off: 404, as a server without the
 * feature answers, sent only after the caller has authenticated and before anything is written.
 */
export const MANAGED_RUNNER_DISABLED = 'MANAGED_RUNNER_DISABLED';

/** The feature is on but this server cannot reconcile (its environment profile is missing or invalid). */
export const MANAGED_RUNNER_UNAVAILABLE = 'MANAGED_RUNNER_UNAVAILABLE';

/** A write that needs the mapping's current revision named another one. */
export const MANAGED_RUNNER_REVISION_CONFLICT = 'MANAGED_RUNNER_REVISION_CONFLICT';

/** A transition the mapping's state does not allow, or one this server version does not perform. */
export const MANAGED_RUNNER_TRANSITION_REFUSED = 'MANAGED_RUNNER_TRANSITION_REFUSED';

/** A managed runner's row is removed only through the managed deletion workflow, never by unregistering. */
export const MANAGED_RUNNER_DELETE_REFUSED = 'MANAGED_RUNNER_DELETE_REFUSED';

/** The server decided this account is not given a managed runner (who is, is the server's decision). */
export const MANAGED_RUNNER_NOT_ELIGIBLE = 'MANAGED_RUNNER_NOT_ELIGIBLE';

/** A team has one managed runner for each of its seats, and they are all made. An admin can assign one of them. */
export const MANAGED_RUNNER_SEATS_TAKEN = 'MANAGED_RUNNER_SEATS_TAKEN';

/** 409: a team's shared Team Cloud Machine is never assigned to an individual member. */
export const TEAM_CLOUD_MACHINE_NOT_ASSIGNABLE = 'TEAM_CLOUD_MACHINE_NOT_ASSIGNABLE';

/** 409: the Team Cloud Machine uses only the team's keys, so no member signs an engine in there. */
export const TEAM_CLOUD_MACHINE_NO_SIGN_IN = 'TEAM_CLOUD_MACHINE_NO_SIGN_IN';

/**
 * An administrator disabled the owner's account: its managed runner is not provisioned, woken or
 * kept running — a running one is put to sleep, its data kept — and every managed runner write is
 * refused 403 with this code until the account is enabled again. The same code every other door
 * refuses a disabled account with.
 */
export const ACCOUNT_DISABLED = 'ACCOUNT_DISABLED';

/**
 * The managed runner is up, but none of its runtimes is installed and signed in and none of its
 * owner's model keys runs on a runtime it has installed, so it is not READY and nothing chooses an
 * engine for its first session. Signing a runtime in on the runner, or adding such a key, clears it.
 * Also the refusal of a first session asked for on a runtime the managed runner cannot run.
 */
export const MODEL_UNAVAILABLE = 'MODEL_UNAVAILABLE';

/**
 * A managed runner's credential is issued for one generation and rotated by the manager when the
 * generation advances; the owner's rotate-token refuses it (409), whether or not the feature is on.
 */
export const MANAGED_RUNNER_ROTATE_REFUSED = 'MANAGED_RUNNER_ROTATE_REFUSED';

/**
 * The managed runner instance protocol (docs/managed-runner-design.md, "Identity and durable
 * mapping"). A managed runner sends, on every request it makes with its runner credential, the
 * generation and the Pod UID of the instance it is, and declares this capability in
 * X-Orbit-Runner-Capabilities. A credential that belongs to a managed runner is accepted only from
 * the instance the manager authorized; a self-managed runner declares nothing and is unaffected.
 */
export const MANAGED_RUNNER_INSTANCE_CAPABILITY = 'managed-runner-instance-v1';
export const MANAGED_RUNNER_GENERATION_HEADER = 'x-orbit-cloud-runner-generation';
export const MANAGED_RUNNER_POD_UID_HEADER = 'x-orbit-cloud-runner-pod-uid';
/** The same two headers as a runner built before they were renamed sends them; the server reads either. */
export const LEGACY_MANAGED_RUNNER_GENERATION_HEADER = 'x-orbit-managed-runner-generation';
export const LEGACY_MANAGED_RUNNER_POD_UID_HEADER = 'x-orbit-managed-runner-pod-uid';

/** 403: a managed runner's credential sent without the instance protocol (an older runner, or a copy). */
export const MANAGED_RUNNER_INSTANCE_REQUIRED = 'MANAGED_RUNNER_INSTANCE_REQUIRED';
/** 403: a generation the manager has moved past. The instance must stop; it is never authorized again. */
export const MANAGED_RUNNER_INSTANCE_SUPERSEDED = 'MANAGED_RUNNER_INSTANCE_SUPERSEDED';
/** 403: the current generation, but not the Pod the manager recorded for it (or a generation never issued). */
export const MANAGED_RUNNER_INSTANCE_NOT_AUTHORIZED = 'MANAGED_RUNNER_INSTANCE_NOT_AUTHORIZED';
/** 403: the mapping is FENCING (or being deleted): no instance of it is authorized until a stop is proven. */
export const MANAGED_RUNNER_INSTANCE_FENCED = 'MANAGED_RUNNER_INSTANCE_FENCED';
/** 503, retryable: the manager has not recorded this generation's Pod yet. */
export const MANAGED_RUNNER_INSTANCE_PENDING = 'MANAGED_RUNNER_INSTANCE_PENDING';

/**
 * Idle sleep (docs/managed-runner-design.md, "Provisioning retry wake and sleep" 7 and 8). A managed
 * runner that declares this capability reports its workload in every heartbeat it sends as the
 * authorized instance, and honours a sleep request: when it has nothing to do it stops claiming,
 * drains and exits on its own, so its Pod ends with the kubelet's report of the stop — the proof the
 * manager needs before it releases compute. A runner that does not declare it is never put to sleep.
 */
export const MANAGED_RUNNER_SLEEP_CAPABILITY = 'managed-runner-sleep-v1';

/** What a managed runner's instance says it is doing, in its heartbeat (`managedWorkload`). */
export interface ManagedRunnerWorkload {
  /** Turns in flight: claimed turns, and turns an engine runs on its own. */
  activeTurns: number;
  /** Background processes of its sessions it is tracking: jobs, services and watches. */
  backgroundJobs: number;
  /** Work its heartbeats handed it that is still running (landings, merges, commits, uploads,
   *  scans, resets), and sign-ins and installs in progress. */
  operations: number;
  /** Events buffered for the control plane and not yet acknowledged by it. */
  unflushedEvents: number;
  /** drive handles holding bytes no commit has taken yet; absent from a runner that has no drive. */
  driveWrites?: number;
  /** The runner's own upkeep of its volume in progress (a dedupe pass); absent while none runs, and from a runner that
   *  counts it among `operations`. Not work: drains the control plane begins on its own (an idle sleep, a roll, a
   *  resize) wait for it, but it neither holds off an owner's sleep nor calls off a drain under way, nor stands in the
   *  way of `sleepReady` — the instance stops it once it accepts. `idleSeconds` runs through it. */
  maintenance?: number;
  /** How long, in whole seconds, all four have been zero; 0 while any is not. */
  idleSeconds: number;
  /** The `requestedAt` of a sleep request this instance, idle, is ready to honour: its acceptance.
   *  Sent only while all four counts are zero; it exits only once the answer is `confirmed`. */
  sleepReady?: string;
}

/** In a heartbeat response to the authorized instance of a draining mapping: stop for sleep. */
export interface ManagedRunnerSleepRequest {
  /** When the manager asked, ISO 8601: the request's identity, echoed back in `sleepReady`. */
  requestedAt: string;
  /** True once the control plane has recorded this instance's acceptance: stop claiming, drain and
   *  exit. Until then the request can still be withdrawn, and the instance keeps running. */
  confirmed?: boolean;
}

/** WAITING_CAPACITY: the environment's fixed budget has no room for this runner now. Retryable by itself. */
export const MANAGED_RUNNER_CAPACITY_UNAVAILABLE = 'MANAGED_RUNNER_CAPACITY_UNAVAILABLE';

/** 409 to an explicit sleep: the runner has work in flight or queued, and sleep never interrupts work. */
export const MANAGED_RUNNER_BUSY = 'MANAGED_RUNNER_BUSY';

/** 409 to an Update Now: the runner already runs the current image (its status has no `update`). */
export const MANAGED_RUNNER_CURRENT = 'MANAGED_RUNNER_CURRENT';

/** The body of POST /api/managed-runner/update-now (docs/managed-runner-update-now-design.md). */
export interface ManagedRunnerUpdateNowRequest {
  /** Stop the running turns to update now. Absent or false: a busy runner is refused 409 MANAGED_RUNNER_BUSY. */
  interruptTurns?: boolean;
}

/** A turn running on the managed runner, as a busy Update Now's 409 lists it. */
export interface ManagedRunnerBusyTurn {
  sessionId: string;
  title: string;
  /** ISO 8601, or null when the session never recorded a start. */
  startedAt: string | null;
}

/** What the owner asked of the managed runner. */
export type ManagedRunnerDesiredState = 'RUNNING' | 'SLEEPING' | 'DELETED';

/** How far the server's manager has got. Only the manager moves it. */
export type ManagedRunnerManagementState =
  | 'REQUESTED'
  | 'WAITING_CAPACITY'
  | 'PROVISIONING'
  | 'STARTING'
  | 'READY'
  | 'DRAINING'
  | 'SLEEPING'
  | 'FENCING'
  | 'FAILED'
  | 'DELETING'
  | 'DELETED';

/** What a read reports: a management state, or that the owner has no mapping at all. */
export type ManagedRunnerReadState = ManagedRunnerManagementState | 'NOT_PROVISIONED';

/** `GET /api/auth/capabilities` → `managedRunners`. Reading it allocates nothing. */
export interface ManagedRunnerCapability {
  enabled: boolean;
  contractVersion: number;
}

/** `GET /api/auth/capabilities` → `documents`: whether this server offers the Drive (ORBIT_DRIVE_ENABLED,
 *  off by default). A server that predates the field always had it on. */
export interface DocumentsCapability {
  enabled: boolean;
}

/** `GET /api/auth/capabilities` → `helpAsk`: whether this server can answer the guide (Ask), which it does only on
 *  its own DEEPSEEK_API_KEY (docs/guide-in-ask-design.md §8 Q1 = A). A server that predates the field says nothing:
 *  read that as no guide. */
export interface HelpAskCapability {
  enabled: boolean;
}

export interface ServerCapabilities {
  managedRunners: ManagedRunnerCapability;
  /** Absent on a server that predates the switch: read that as on. */
  documents?: DocumentsCapability;
  helpAsk?: HelpAskCapability;
}

/** A safe, structured cause. Never a raw infrastructure error, endpoint or credential. */
export interface ManagedRunnerReason {
  code: string;
  message: string;
  retryable: boolean;
}

export interface ManagedRunnerActions {
  canEnsure: boolean;
  canWake: boolean;
  canSleep: boolean;
  canRetry: boolean;
  canDelete: boolean;
}

/**
 * `GET /api/managed-runner`, and the body of every accepted managed runner write: the
 * authenticated owner's mapping, stored and derived, without allocating anything. Ids use the
 * existing public id codec, timestamps ISO 8601; ids are null before the mapping exists.
 */
export interface ManagedRunnerStatus {
  contractVersion: number;
  /** The server's switch. False: management is frozen and every action is refused. */
  enabled: boolean;
  /** The mapping's compare-and-set revision; 0 when there is none. */
  revision: number;
  managementState: ManagedRunnerReadState;
  desiredState: ManagedRunnerDesiredState | null;
  runnerId: string | null;
  /** @deprecated Always null: a managed runner has no default workspace (docs/managed-runner-no-default-workspace.md). */
  workspaceId: string | null;
  /** The runner row's own heartbeat observation (`ONLINE`, `OFFLINE`, `DRAINING`). */
  heartbeatStatus: string | null;
  lastHeartbeatAt: string | null;
  /** READY with a fresh heartbeat: new session turns can be claimed. */
  usable: boolean;
  reason: ManagedRunnerReason | null;
  retryAfter: string | null;
  /**
   * Its next automatic try, kept as the manager stored it: a restart's backoff, or a FAILED runner's slow retry
   * (taken once it is due and work is waiting, so it may be past). Null when none is scheduled. FAILED with a
   * retryable reason and this set, it comes back by itself, and work sent to it waits for it. Absent from an older
   * server.
   */
  nextAttemptAt?: string | null;
  /** How many tries in a row it has spent on its way up or restarting since it last stood up; 0 when none. Absent
   *  from an older server. */
  attempt?: number;
  /** What the runner was found ready with when it became READY: a runtime installed and signed in
   *  on it (its name), or else one of the owner's own model keys a runtime installed on it runs (the
   *  key's slug). A default workspace with no history starts its first session on it. Null until then. */
  initialProvider: string | null;
  /**
   * What a first session in the default workspace, sent with nothing named, starts on now, by the
   * rule the session's create applies: `initialProvider` once the runner has been READY; before
   * that, the owner's own model key such a session is queued on until the runner is ready — while
   * the runner has not reported its engines yet, or reported that key's engine installed. Null when
   * there is none, and such a session would be refused MODEL_UNAVAILABLE. Absent from a server that
   * predates it, which queued nothing before READY: read `initialProvider` then.
   */
  firstSessionProvider?: string | null;
  /** The runner runs an older build than the current image's. Absent when it runs the current one, when it is
   *  not running (asleep, failed, being provisioned), when the server cannot tell, and from an older server. */
  update?: ManagedRunnerUpdate;
  /** A newer release held by the account’s Beta updates preference. */
  betaHeld?: { latest: string };
  /** Its size was changed while it runs: it is recreated at the new one once its work is done. Absent when it runs at
   *  its size, when it is not running (an asleep runner simply wakes at its size), and from an older server. */
  resize?: ManagedRunnerResize;
  actions: ManagedRunnerActions;
}

/**
 * A running Cloud Runner whose size was changed (an administrator set, changed or cleared it). It is never stopped
 * with a turn running: it keeps its old size until its work is done, then drains and comes back at the new one.
 * The administrator's Cloud Runner size answer carries the same (`resize`).
 */
export interface ManagedRunnerResize {
  /** The size it comes back at: CPU in millicores, memory in MiB. */
  size: { cpuMillis: number; memoryMiB: number };
  /** `waiting`: still running at its old size until its work is done. `restarting`: idle, and being recreated. */
  phase: 'waiting' | 'restarting';
  /** While `waiting`: the sessions with a turn running on it now. 0 otherwise. */
  runningSessions: number;
  /** While `waiting`: the sessions with a turn queued for it, which it takes before it drains. 0 otherwise. Absent
   *  from an older server. */
  queuedSessions?: number;
  /** While `waiting`: the background jobs running on it, by its own report or the records, whichever is more. 0
   *  otherwise. Absent from an older server. */
  backgroundJobs?: number;
  /** One English sentence for the owner and the administrator: "Restarting at 4 cores / 8 GiB after 2 background jobs
   *  finish.", or "Restarting at 4 cores / 8 GiB now." once nothing holds it. */
  message: string;
}

/** One build of the managed runner image: the source commit it was built from, and when, if known. */
export interface ManagedRunnerBuild {
  /** The source commit. Empty on `running` when the runner reports a release version, whose commit the server is not
   *  told. */
  sha: string;
  /** The release it was published for, as its runner reports it (`0.1.261-beta.83`). Absent for an image built from a
   *  checkout, whose runner reports `managed-<sha>`, and from an older server. */
  version?: string;
  builtAt?: string;
}

/**
 * The managed runner's container was made from an older image than the one it would be made from now
 * (docs/managed-runner-update-now-design.md). `available`: READY on the older build. `updating`: the owner's
 * Update Now, or an image roll, is on its way to the next container, made from the current one.
 */
export interface ManagedRunnerUpdate {
  running: ManagedRunnerBuild;
  current: ManagedRunnerBuild;
  phase: 'available' | 'updating';
  /** `updating` on a busy runner whose backend cannot stop it (neither Docker nor Kubernetes, which both can): the
   *  owner's Update Now waits for the runner to be idle and interrupts nothing. Absent otherwise. */
  waitsForIdle?: true;
}

/** The body of every managed runner write. */
export interface ManagedRunnerWriteRequest {
  /** Required: a retried request with the same key is answered with the same mapping. */
  idempotencyKey: string;
  /** The revision the caller read; required by retry, sleep and delete. */
  revision?: number;
}
