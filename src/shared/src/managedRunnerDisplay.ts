/**
 * What Web, macOS and iOS show for the signed-in owner's managed runner
 * (docs/managed-runner-design.md, "Server and three client interfaces"): one reading of the server's
 * capability and status answers, so the three clients say the same thing about the same state.
 *
 * `managed-runner-states.fixture.json` holds the server's answers for every state with the display
 * each one gets. The apiserver derives every answer in it from stored inputs, the shared spec holds
 * this function to the displays, the web renders them, and OrbitKit's mirror of this function is
 * held to the same file: a state the server can answer cannot be drawn two ways.
 *
 * Only the capability and the status fields are read — never a runner's name or its heartbeat.
 * With the capability missing, switched off or of a contract this file does not know, or a status
 * that says the switch is off, there is no managed UI at all and every client behaves as before.
 */
import {
  MANAGED_RUNNER_CONTRACT_VERSION,
  MANAGED_RUNNER_UNAVAILABLE,
  MODEL_UNAVAILABLE,
  type ManagedRunnerReadState,
  type ManagedRunnerStatus,
} from './managedRunner';
import { t as englishT } from './i18n/generated/en.js';
import type { createTranslator } from './i18n/generated/keys.js';
import type { PlainMessageKey } from './settingsIndex';

/** A client passes the translator it loaded; left out, the words are English. */
type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * `GET /api/auth/capabilities`, as a client reads it: managed UI only for this contract, switched on.
 * A missing member, `enabled: false`, another contract version, a malformed body and a failed read
 * (`null`/`undefined`, a pre-feature server's 404 included) all mean none.
 */
export function managedRunnersOffered(capabilities: unknown): boolean {
  if (!capabilities || typeof capabilities !== 'object') return false;
  const member = (capabilities as { managedRunners?: unknown }).managedRunners;
  if (!member || typeof member !== 'object') return false;
  const { enabled, contractVersion } = member as { enabled?: unknown; contractVersion?: unknown };
  return enabled === true && contractVersion === MANAGED_RUNNER_CONTRACT_VERSION;
}

export type ManagedRunnerDisplayKind =
  /** NOT_PROVISIONED, and the server offers one: Set up. */
  | 'setup'
  /** NOT_PROVISIONED, and the server does not give this account one (the reason says why). */
  | 'notOffered'
  /** REQUESTED, PROVISIONING or STARTING before the runner was ever ready. */
  | 'preparing'
  /** Asleep with work asking for it, or starting up again after it had been ready. */
  | 'waking'
  /** Starting, but no runtime is installed and signed in on it (MODEL_UNAVAILABLE). */
  | 'modelUnavailable'
  | 'waitingCapacity'
  /** READY and usable. */
  | 'available'
  /** READY, but its heartbeat is not fresh: unavailable, not proven dead. */
  | 'unresponsive'
  /** DRAINING. */
  | 'stopping'
  | 'sleeping'
  /** FENCING: no safe retry exists; an operator's proof is awaited. */
  | 'waitingOperator'
  | 'failed'
  /** DELETING. */
  | 'removing'
  /** DELETED. */
  | 'removed';

export interface ManagedRunnerDisplay {
  kind: ManagedRunnerDisplayKind;
  title: string;
  /** The server's reason sentence when it gave one; else, while a resize waits or restarts it (`resize`), the server's
   *  sentence of what it restarts at and what it waits for; else the state's own sentence. */
  detail: string;
  /** Offer Retry — POST /managed-runner/retry with the read revision: FAILED, and the server allows it. */
  retry: boolean;
  /** Offer Set up — POST /managed-runner/ensure: no mapping, and the server offers one. */
  ensure: boolean;
  /** Point at the runner's runtimes in Infrastructure: what it lacks is a runtime signed in. */
  signIn: boolean;
  /**
   * Messages and turns sent now are accepted and wait for the runner: the states the server's own
   * demand hook answers as coming back by themselves (managed-runner-demand.ts), FAILED with its slow
   * retry scheduled (a retryable reason and `nextAttemptAt`) among them: work sent to it waits, and is
   * what lets that retry be taken. Work sent while it is FAILED with no next try, FENCING or being
   * removed would wait for an owner or an operator, so it is not offered;
   * nor while the server reports MANAGED_RUNNER_UNAVAILABLE, when no manager runs to start it; nor to
   * a runner asleep or going to sleep that the server offers no wake for (`canWake`), as for a
   * disabled account, whose demand it no longer records.
   */
  acceptsWork: boolean;
  /**
   * A first session in the managed default workspace can start: the server names what it starts on
   * (`firstSessionProvider` — the runtime the runner was found ready with, or before that the owner's
   * key the session waits for the runner on). With none the server refuses that session with
   * MODEL_UNAVAILABLE, so no client offers a default engine for it.
   */
  startsNewSession: boolean;
  /** The state moves by itself: read the status again soon. */
  moving: boolean;
}

/** The fixed words, as their catalog keys. */
export const MANAGED_RUNNER_COPY_KEYS = {
  title: {
    setup: 'sessions.consoleManagedSetupTitle',
    notOffered: 'sessions.consoleManagedNoneTitle',
    preparing: 'sessions.consoleManagedPreparingTitle',
    waking: 'sessions.consoleManagedWakingTitle',
    modelUnavailable: 'sessions.consoleManagedNeedsModelTitle',
    waitingCapacity: 'sessions.consoleManagedWaitingCapacity',
    available: 'sessions.consoleManagedReadyTitle',
    unresponsive: 'sessions.consoleManagedUnresponsiveTitle',
    stopping: 'sessions.consoleManagedStoppingTitle',
    sleeping: 'sessions.consoleManagedAsleepTitle',
    waitingOperator: 'sessions.consoleManagedWaitingOperator',
    failed: 'sessions.consoleManagedFailedTitle',
    removing: 'sessions.consoleManagedRemovingTitle',
    removed: 'sessions.consoleManagedRemovedTitle',
  } satisfies Record<ManagedRunnerDisplayKind, PlainMessageKey>,
  /** Said when the server gave no reason. */
  detail: {
    setup: 'sessions.consoleManagedSetupDetail',
    notOffered: 'sessions.consoleManagedNoneDetail',
    preparing: 'sessions.consoleManagedPreparingDetail',
    waking: 'sessions.consoleManagedWakingDetail',
    modelUnavailable: 'sessions.consoleManagedNeedsModelDetail',
    waitingCapacity: 'sessions.consoleManagedWaitingCapacityDetail',
    available: 'sessions.consoleManagedReadyDetail',
    unresponsive: 'sessions.consoleManagedUnresponsiveDetail',
    stopping: 'sessions.consoleManagedStoppingDetail',
    sleeping: 'sessions.consoleManagedAsleepDetail',
    waitingOperator: 'sessions.consoleManagedWaitingOperatorDetail',
    failed: 'sessions.consoleManagedFailedDetail',
    removing: 'sessions.consoleManagedRemovingDetail',
    removed: 'sessions.consoleManagedRemovedDetail',
  } satisfies Record<ManagedRunnerDisplayKind, PlainMessageKey>,
  retry: 'common.retry',
  ensure: 'sessions.consoleManagedSetUp',
  signIn: 'sessions.consoleManagedOpenMachines',
  registerOwn: 'sessions.managedNoticeRegisterOwn',
  /**
   * The state as a machine row's short label, in place of the heartbeat's Online/Offline: a managed
   * runner asleep is Asleep, never Offline (docs/managed-runner-existing-account-entry-design.md, D4).
   * `notOffered` has no row (D2).
   */
  short: {
    setup: 'sessions.consoleManagedSetUp',
    preparing: 'sessions.consoleManagedPreparing',
    waking: 'sessions.consoleManagedWaking',
    modelUnavailable: 'sessions.consoleManagedNeedsModel',
    waitingCapacity: 'sessions.consoleManagedWaitingCapacity',
    available: 'sessions.consoleManagedReady',
    unresponsive: 'sessions.consoleManagedUnresponsive',
    stopping: 'sessions.consoleManagedStopping',
    sleeping: 'sessions.consoleManagedAsleep',
    waitingOperator: 'sessions.consoleManagedWaitingOperator',
    failed: 'common.statusFailed',
    removing: 'sessions.consoleManagedRemoving',
    removed: 'sessions.consoleManagedRemoved',
  } satisfies Record<ManagedRunnerRowKind, PlainMessageKey>,
  /** The machine list's entry for an account with no mapping that the server offers one (D1). */
  entry: {
    title: 'sessions.consoleManagedEntry',
    action: 'sessions.consoleManagedSetUp',
    /** The row's subtitle on iPhone and Android. */
    subtitle: 'sessions.consoleManagedEntryDetail',
    /** The web's Set up page, beside the notice. */
    page: 'projects.managedSetupPageNote',
    /** On Add a machine, linking to the Set up entry. */
    register: 'projects.managedRegisterEntry',
  },
  /** Asked before Set up on an account that already has a runner or a workspace (D3). */
  confirm: {
    title: 'sessions.consoleManagedConfirm',
    body: 'sessions.consoleManagedConfirmBody',
    cancel: 'common.cancel',
    confirm: 'sessions.consoleManagedSetUp',
  },
  /** Sleep is not a fault: a sending client wakes it, and nothing warns that it is offline. */
  asleep: {
    /** The machine row's detail line beside Asleep. */
    row: 'sessions.consoleManagedAsleepRow',
    /** Above the composer of a workspace whose managed runner is asleep. */
    composer: 'sessions.consoleManagedAsleepComposer',
  },
  /**
   * A managed runner's setup card while it is not up (`managedSetupState`; board
   * docs/mocks/managed-runner-no-default-workspace): it has no workspace until the owner makes one there.
   */
  setup: {
    /** The notice over the card, in place of the offline one. */
    notice: {
      preparing: 'sessions.consoleManagedNoticePreparing',
      asleep: 'sessions.consoleManagedNoticeAsleep',
    },
    /** Under a typed folder name, which a runner that is not up cannot check. */
    folderUnchecked: {
      preparing: 'sessions.consoleManagedFolderPreparing',
      asleep: 'sessions.consoleManagedFolderAsleep',
    },
  },
} as const;

type Words<T> = { readonly [K in keyof T]: T[K] extends string ? string : Words<T[K]> };

const wordsOf = <T extends object>(keys: T, t: TranslateFn): Words<T> =>
  Object.fromEntries(
    Object.entries(keys).map(([name, key]) => [name, typeof key === 'string' ? t(key as PlainMessageKey) : wordsOf(key, t)]),
  ) as Words<T>;

/** MANAGED_RUNNER_COPY_KEYS in the UI language of `t`. */
export const managedRunnerCopy = (t: TranslateFn = englishT) => wordsOf(MANAGED_RUNNER_COPY_KEYS, t);

/** The same in English. `managed-runner-states.fixture.json` carries the same for every state. */
export const MANAGED_RUNNER_COPY = managedRunnerCopy();

/** Every display kind that has a machine row: all but `notOffered` (D2). */
export type ManagedRunnerRowKind = Exclude<ManagedRunnerDisplayKind, 'notOffered'>;

/**
 * How a machine row marks the state: `ready` green, `progress` a spinner, `idle` grey (asleep is
 * neutral, never the colour of a fault), `attention` orange.
 */
export type ManagedRunnerRowTone = 'ready' | 'progress' | 'idle' | 'attention';

export const MANAGED_RUNNER_ROW_TONE = {
  setup: 'idle',
  preparing: 'progress',
  waking: 'progress',
  modelUnavailable: 'attention',
  waitingCapacity: 'progress',
  available: 'ready',
  unresponsive: 'progress',
  stopping: 'progress',
  sleeping: 'idle',
  waitingOperator: 'attention',
  failed: 'attention',
  removing: 'progress',
  removed: 'idle',
} as const satisfies Record<ManagedRunnerRowKind, ManagedRunnerRowTone>;

/** A machine row's reading of the account's managed runner. */
export interface ManagedRunnerRow {
  kind: ManagedRunnerRowKind;
  /** MANAGED_RUNNER_COPY.short: shown instead of Online/Offline. */
  label: string;
  tone: ManagedRunnerRowTone;
  /** A calm line under the label, where the state has one (asleep); else null. */
  detail: string | null;
  /** Sending to it is accepted and wakes or waits for it: no "runner offline" warning. */
  acceptsWork: boolean;
  /** Asleep or going to sleep, and a message would wake it. */
  asleep: boolean;
}

/**
 * Whether the runner a client is about to show (a machine row, or a workspace's runner) is the
 * account's managed runner, and how to show it. Null when it is not, or there is no managed UI for
 * the status: the client then shows that runner by its heartbeat, as before.
 */
export function managedRunnerRow(
  runnerId: string | null | undefined,
  status: ManagedRunnerStatus | null | undefined,
  t: TranslateFn = englishT,
): ManagedRunnerRow | null {
  if (!runnerId || !status || status.runnerId !== runnerId) return null;
  const display = managedRunnerDisplay(status, t);
  if (!display || display.kind === 'notOffered') return null;
  const kind = display.kind;
  const tone = MANAGED_RUNNER_ROW_TONE[kind];
  return {
    kind,
    label: t(MANAGED_RUNNER_COPY_KEYS.short[kind]),
    // A spinner only while it moves by itself (not while the environment is unavailable).
    tone: tone === 'progress' && !display.moving ? 'idle' : tone,
    detail: kind === 'sleeping' && display.acceptsWork ? t(MANAGED_RUNNER_COPY_KEYS.asleep.row) : null,
    acceptsWork: display.acceptsWork,
    asleep: (kind === 'sleeping' || kind === 'stopping') && display.acceptsWork,
  };
}

/**
 * How a machine's setup card treats the account's managed runner (docs/managed-runner-no-default-workspace.md):
 * `preparing` while it is not up and was never ready, `asleep` while it is not up after it had been; either way the
 * card takes a new folder, unchecked, and makes the workspace, and the first message waits for it or wakes it. Null when the
 * runner is not the managed one, when it is up or unresponsive (the card reads its heartbeat, as for any machine),
 * or when it is in a state no work is accepted in (failed, an operator awaited, removed, switched off).
 */
export type ManagedSetupState = 'preparing' | 'asleep';

export function managedSetupState(
  runnerId: string | null | undefined,
  status: ManagedRunnerStatus | null | undefined,
): ManagedSetupState | null {
  const row = managedRunnerRow(runnerId, status);
  if (!row || !row.acceptsWork || row.kind === 'available' || row.kind === 'unresponsive' || row.kind === 'failed') return null;
  return status?.initialProvider ? 'asleep' : 'preparing';
}

/** How often a client reads the status again: soon while it moves by itself, rarely otherwise. */
export const MANAGED_RUNNER_STATUS_POLL_SECONDS = { moving: 5, settled: 30 } as const;

/** The states the server's demand hook queues work for (managed-runner-demand.ts COMING_BACK). */
const COMING_BACK: ReadonlySet<ManagedRunnerReadState> = new Set<ManagedRunnerReadState>([
  'REQUESTED', 'WAITING_CAPACITY', 'PROVISIONING', 'STARTING', 'READY', 'DRAINING', 'SLEEPING',
]);

const SLEEP_STATES: ReadonlySet<ManagedRunnerReadState> = new Set<ManagedRunnerReadState>(['DRAINING', 'SLEEPING']);

const MOVING: ReadonlySet<ManagedRunnerDisplayKind> = new Set<ManagedRunnerDisplayKind>([
  'preparing', 'waking', 'modelUnavailable', 'waitingCapacity', 'unresponsive', 'stopping', 'removing',
]);

/** FAILED, retryable, with its next automatic try recorded (managed-runner-demand.ts `slowRetryScheduled`). */
function slowRetryScheduled(status: ManagedRunnerStatus): boolean {
  return status.managementState === 'FAILED' && !!status.nextAttemptAt && status.reason?.retryable === true;
}

/** The causes a stopped instance is restarted or failed for: `managedRunnerNextTry` speaks for these alone. */
const STOPPED_CAUSES: ReadonlySet<string> = new Set([
  'POD_RESTARTING', 'POD_RESTARTING_OUT_OF_MEMORY', 'POD_RESTARTING_STORAGE_FULL', 'POD_RESTARTING_VOLUME_FAILED',
  'POD_TERMINATED', 'POD_OUT_OF_MEMORY', 'POD_STORAGE_FULL', 'POD_VOLUME_FAILED',
]);

/**
 * The words under the cause of a runner restarting or failed with a next automatic try (`managedRunnerNextTry`). The
 * web draws them; OrbitKit and Android do not yet, so they are not in the fixture's shared copy.
 */
export const managedRunnerNextTryCopy = (t: TranslateFn = englishT) => ({
  attempt: (attempt: number) => t('projects.managedAttempt', { attempt: String(attempt) }),
  at: (time: string) => t('projects.managedNextTryAt', { time }),
  due: t('projects.managedNextTryDue'),
  /** Retry's label while an automatic try is scheduled anyway. */
  retryNow: t('sessions.transcriptRetryNow'),
});
export const MANAGED_RUNNER_NEXT_TRY_COPY = managedRunnerNextTryCopy();

export interface ManagedRunnerNextTry {
  /** The try in a row it is on. */
  attempt: number;
  /** When it is tried again by itself; null once that time has passed (it is taken as soon as work is waiting). */
  at: Date | null;
}

/**
 * For a managed runner whose instance stopped and is restarting, or failed with its slow retry scheduled: the attempt
 * it is on and its next automatic try, which a client shows under the cause (the display's `detail`). Null otherwise.
 */
export function managedRunnerNextTry(status: ManagedRunnerStatus | null | undefined, now: Date = new Date()): ManagedRunnerNextTry | null {
  if (!status?.nextAttemptAt || !status.reason || !STOPPED_CAUSES.has(status.reason.code)) return null;
  const restarting = status.managementState === 'REQUESTED' || status.managementState === 'WAITING_CAPACITY';
  if (!restarting && !slowRetryScheduled(status)) return null;
  const at = new Date(status.nextAttemptAt);
  if (Number.isNaN(at.getTime())) return null;
  return { attempt: Math.max(1, status.attempt ?? 1), at: at > now ? at : null };
}

function displayKind(status: ManagedRunnerStatus): ManagedRunnerDisplayKind | null {
  switch (status.managementState) {
    case 'NOT_PROVISIONED':
      return status.actions.canEnsure ? 'setup' : 'notOffered';
    case 'REQUESTED':
    case 'PROVISIONING':
    case 'STARTING':
      if (status.reason?.code === MODEL_UNAVAILABLE) return 'modelUnavailable';
      // No environment to start it in: only an operator fixes that, first start or not.
      if (status.reason?.code === MANAGED_RUNNER_UNAVAILABLE) return 'waitingOperator';
      // `initialProvider` is recorded when the runner becomes READY and kept: starting with one is
      // starting again.
      return status.initialProvider ? 'waking' : 'preparing';
    case 'WAITING_CAPACITY':
      return 'waitingCapacity';
    case 'READY':
      return status.usable ? 'available' : 'unresponsive';
    case 'DRAINING':
      return 'stopping';
    case 'SLEEPING':
      // Demand sets the desired state back to RUNNING before the manager's next pass moves it. A wake the
      // server would not perform (no environment, a disabled account) leaves it asleep.
      return status.desiredState === 'RUNNING' && status.actions.canWake ? 'waking' : 'sleeping';
    case 'FENCING':
      return 'waitingOperator';
    case 'FAILED':
      return 'failed';
    case 'DELETING':
      return 'removing';
    case 'DELETED':
      return 'removed';
    default:
      // A state this contract does not name: no managed UI rather than a guess.
      return null;
  }
}

/** The display for a status, or null when there is no managed UI for it. */
export function managedRunnerDisplay(status: ManagedRunnerStatus | null | undefined, t: TranslateFn = englishT): ManagedRunnerDisplay | null {
  if (!status || status.enabled !== true || status.contractVersion !== MANAGED_RUNNER_CONTRACT_VERSION) return null;
  const kind = displayKind(status);
  if (!kind) return null;
  const reason = status.reason ?? null;
  // Switched on without a usable environment: nothing reconciles, so nothing moves by itself.
  const frozen = reason?.code === MANAGED_RUNNER_UNAVAILABLE;
  // Asleep, or going to sleep, it comes back only on a wake the server would perform.
  const wakeable = !SLEEP_STATES.has(status.managementState) || status.actions.canWake;
  const acceptsWork = !frozen && wakeable && (COMING_BACK.has(status.managementState) || slowRetryScheduled(status));
  return {
    kind,
    title: t(MANAGED_RUNNER_COPY_KEYS.title[kind]),
    detail: (kind !== 'available' && reason?.message) || resizeDetail(kind, status) || t(MANAGED_RUNNER_COPY_KEYS.detail[kind]),
    retry: status.managementState === 'FAILED' && status.actions.canRetry,
    ensure: status.managementState === 'NOT_PROVISIONED' && status.actions.canEnsure,
    signIn: reason?.code === MODEL_UNAVAILABLE && !!status.runnerId,
    acceptsWork,
    startsNewSession: acceptsWork && !!firstSessionProvider(status),
    moving: !frozen && MOVING.has(kind),
  };
}

/** A resize's sentence while it waits (READY: `available`) or restarts (its drain: `stopping`), which is not a sleep. */
function resizeDetail(kind: ManagedRunnerDisplayKind, status: ManagedRunnerStatus): string | null {
  const resize = status.resize;
  if (!resize) return null;
  return (kind === 'available' && resize.phase === 'waiting') || (kind === 'stopping' && resize.phase === 'restarting') ? resize.message : null;
}

/**
 * What a first session on the managed runner starts on, as the server says: its
 * `firstSessionProvider`, or from a server that predates that field, `initialProvider` (which the
 * field equals whenever the runner has one).
 */
export function firstSessionProvider(status: ManagedRunnerStatus): string | null {
  return status.firstSessionProvider ?? status.initialProvider ?? null;
}
