import { legacyRunFailureKind, parseRunFailureKind, RunFailureKind } from './runFailureKind';
import { SOURCE_REFUSAL_CODES, type SourceRefusalCode } from './source';

/**
 * Why a failed session failed, as a class a client draws a card and a mark for (the session failure reasons plan,
 * option B, section 4). Each class answers one question: who has to act next.
 *
 * The class is never stored. The place that decided a failure writes a short code (`failure_code` on the turn, copied
 * to the session beside `failure_kind`), and `sessionFailureReason` derives the class from that code, the provider's
 * failure kind and the source refusal code, so regrouping the classes later needs no migration.
 */
export const SESSION_FAILURE_CLASSES = [
  /** Orbit, its runner or the engine process broke. Orbit acts. */
  'HARNESS',
  /** The account's allowance is used up. Wait, or switch account or model. */
  'PROVIDER_LIMIT',
  /** The provider could not answer for now. Wait. */
  'PROVIDER_UNAVAILABLE',
  /** The account was refused. The person signs in or fixes the account. */
  'AUTH',
  /** The machine or workspace cannot run this yet. The person fixes the machine or project. */
  'SETUP',
  /** The provider refused this message. The person changes the message. */
  'REQUEST',
  /** The task's own command ran and disagreed. The agent or the person fixes the work. */
  'TASK_CHECK',
  /** A project rule stopped the run on purpose. Wait for, or fix, the named condition. */
  'POLICY_GATE',
] as const;
export type SessionFailureClass = (typeof SESSION_FAILURE_CLASSES)[number];

/**
 * The code a writer records when it decided the failure but nothing names it: the explicit "unclassified". It is not
 * a class and never defaults to HARNESS, which would blame Orbit (plan section 4, rule 2). A provider kind beside it
 * still classifies the failure.
 */
export const UNCLASSIFIED_FAILURE = 'UNCLASSIFIED';

/** Orbit's own failure codes and the class each one is in (plan section 4, the first set). */
export const SESSION_FAILURE_CODE_CLASSES = {
  /** The engine did not come up in time (the Codex app-server handshake, a checkout never prepared). */
  ENGINE_START_TIMEOUT: 'HARNESS',
  /** The engine process exited under a turn, or as it was starting (the Codex app-server). */
  ENGINE_EXITED: 'HARNESS',
  /** The engine broke the protocol the runner speaks with it: unreadable output, an unknown stop reason or protocol
   *  version, no answer to a message. */
  ENGINE_PROTOCOL: 'HARNESS',
  /** The engine never reported a session id (the reaper's `<engine> runtime not initialized`). */
  RUNTIME_NOT_INITIALIZED: 'HARNESS',
  /** The runner went silent under a turn (the reaper's `runner offline`). */
  RUNNER_LOST: 'HARNESS',
  /** The message was handed to the engine three times and nothing answered it. */
  NO_ANSWER: 'HARNESS',
  /** The task's check could not finish on the machine, so nothing was compared. */
  CHECK_INTERRUPTED: 'HARNESS',
  /** An engine reported a failure without a reason (the visible form of the plan's section 2 defect). */
  REASON_MISSING: 'HARNESS',
  /** The engine's process could not be started. */
  ENGINE_START_FAILED: 'HARNESS',
  /** Orbit could not prepare, read or write the private files, state or turn record it keeps for the engine. */
  ENGINE_STATE_UNUSABLE: 'HARNESS',
  /** Antigravity's approval hook was no longer in force, so Orbit stopped it. */
  APPROVAL_GATE_LOST: 'HARNESS',
  /** The runner gave up sending the session's events. */
  EVENTS_GIVEN_UP: 'HARNESS',
  /** The server refused to activate or release the runner's claim on the session's messages. */
  RUNNER_LINK_FAILED: 'HARNESS',
  /** The engine CLI is not installed and could not be. */
  ENGINE_NOT_INSTALLED: 'SETUP',
  /** The runner has no driver for the session's engine, or reports a finished check without its exit code: it must be
   *  updated. */
  RUNNER_TOO_OLD: 'SETUP',
  /** The directory the engine has to start in cannot be used (a Drive chat's mount gone, or a checkout whose `.agents`
   *  configuration Orbit does not start Antigravity on). */
  WORK_DIR_UNUSABLE: 'SETUP',
  /** The task's check found no tool to run. */
  CHECK_TOOL_MISSING: 'SETUP',
  /** What the machine holds keeps the session's permission mode from being enforced: a configuration file the engine
   *  loads without asking, or a sandbox that does not start. */
  SETTINGS_NOT_ENFORCEABLE: 'SETUP',
  /** The conversation could not be carried to the account the session runs on now. */
  CONVERSATION_NOT_RESUMABLE: 'SETUP',
  /** The task's own command ran and exited with another code than the one it declares. */
  CHECK_MISMATCH: 'TASK_CHECK',
  /** Orbit's own models stopped the turn: the free credit was never accepted, is used up, has ended, or is held for other
   *  requests, or free use reached the server's limit for the day (ORBIT_MODELS_FREE_REFUSALS). */
  ORBIT_MODELS_CREDIT_NONE: 'PROVIDER_LIMIT',
  ORBIT_MODELS_CREDIT_USED_UP: 'PROVIDER_LIMIT',
  ORBIT_MODELS_CREDIT_ENDED: 'PROVIDER_LIMIT',
  ORBIT_MODELS_CREDIT_HELD: 'PROVIDER_LIMIT',
  ORBIT_MODELS_FREE_DAILY_LIMIT: 'PROVIDER_LIMIT',
  /** The same, paid from the balance: it does not cover more, or the account's own monthly limit is reached
   *  (ORBIT_MODELS_BALANCE_REFUSALS). */
  ORBIT_MODELS_BALANCE_EMPTY: 'PROVIDER_LIMIT',
  ORBIT_MODELS_MONTHLY_LIMIT: 'PROVIDER_LIMIT',
} as const satisfies Record<string, SessionFailureClass>;
export type SessionFailureCode = keyof typeof SESSION_FAILURE_CODE_CLASSES;
export const SESSION_FAILURE_CODES = Object.keys(SESSION_FAILURE_CODE_CLASSES) as SessionFailureCode[];

/**
 * Orbit's own codes classed HARNESS: the failures that are Orbit's, its runner's or the engine process's, never the
 * task's or its model's. Not counted against the task, as every code in NOT_COUNTED_FAILURE_CODES is; this narrower
 * list is what earns the one automatic re-send of a run where nothing ran (apiserver sessions/harness-retry.ts).
 */
export const HARNESS_FAILURE_CODES: readonly SessionFailureCode[] = SESSION_FAILURE_CODES
  .filter((code) => SESSION_FAILURE_CODE_CLASSES[code] === 'HARNESS');

/** Whether a recorded `failure_code` is one of Orbit's HARNESS codes. Absent, unknown or any other class: false. */
export function isHarnessFailureCode(value: unknown): value is SessionFailureCode {
  return typeof value === 'string' && (HARNESS_FAILURE_CODES as readonly string[]).includes(value);
}

/** What a writer records in `failure_code`: one of Orbit's codes, a source refusal code, or the explicit unclassified. */
export type RecordedFailureCode = SessionFailureCode | SourceRefusalCode | typeof UNCLASSIFIED_FAILURE;

/**
 * The codes a runner may send on `/turn-complete` and `/finalize` (`failureCode`): the ones the runner itself decides.
 * The rest are the server's to decide (a runner offline, a message nobody answered, a check that disagreed), so a
 * runner's claim to one of them is ignored like an unknown code.
 */
export const RUNNER_FAILURE_CODES: readonly SessionFailureCode[] = [
  'ENGINE_START_TIMEOUT',
  'ENGINE_EXITED',
  'ENGINE_PROTOCOL',
  'ENGINE_NOT_INSTALLED',
  'RUNNER_TOO_OLD',
  'WORK_DIR_UNUSABLE',
  'REASON_MISSING',
  'CHECK_INTERRUPTED',
  'CHECK_TOOL_MISSING',
  'ENGINE_START_FAILED',
  'ENGINE_STATE_UNUSABLE',
  'APPROVAL_GATE_LOST',
  'EVENTS_GIVEN_UP',
  'RUNNER_LINK_FAILED',
  'SETTINGS_NOT_ENFORCEABLE',
  'CONVERSATION_NOT_RESUMABLE',
];

/** The provider's failure kinds and their classes: a kind is the provider's claim, never Orbit's guess. */
export const RUN_FAILURE_KIND_CLASSES: Readonly<Record<RunFailureKind, SessionFailureClass>> = {
  [RunFailureKind.USAGE_LIMIT]: 'PROVIDER_LIMIT',
  [RunFailureKind.CAPACITY]: 'PROVIDER_UNAVAILABLE',
  [RunFailureKind.TRANSPORT]: 'PROVIDER_UNAVAILABLE',
  [RunFailureKind.CREDENTIAL_REFUSED]: 'AUTH',
  [RunFailureKind.ACCOUNT_ACTION_REQUIRED]: 'AUTH',
  [RunFailureKind.ACCESS_DENIED]: 'AUTH',
  [RunFailureKind.REQUEST_REFUSED]: 'REQUEST',
};

/** The source refusal codes (source.ts) and their classes: a project rule is POLICY_GATE, the rest are SETUP. */
export const SOURCE_REFUSAL_CLASSES: Readonly<Record<SourceRefusalCode, SessionFailureClass>> = {
  PROJECT_CODEBASE_UNBOUND: 'SETUP',
  BASE_REPO_MISMATCH: 'SETUP',
  SOURCE_AUTHORITY_UNREACHABLE: 'SETUP',
  SOURCE_REMOTE_MISSING: 'SETUP',
  SOURCE_WORK_DIR_NOT_GIT: 'SETUP',
  BASE_REF_NOT_FOUND: 'SETUP',
  BASE_SHA_UNAVAILABLE: 'SETUP',
  DEPENDENCY_BASE_NOT_LANDED: 'POLICY_GATE',
  WORKTREE_REQUIRED: 'SETUP',
  CHECKOUT_FAILED: 'SETUP',
  SOURCE_PROTOCOL_UNSUPPORTED: 'SETUP',
  SOURCE_PIN_IMMUTABLE: 'SETUP',
  CODEBASE_AUTHORITY_INVALID: 'SETUP',
  FORK_SOURCE_NOT_REACHABLE: 'SETUP',
  FORK_IN_BOUND_PROJECT: 'POLICY_GATE',
};

/**
 * The classes whose failures say nothing about the task or its model: Orbit, its runner or the engine process broke
 * (HARNESS), the machine or workspace cannot run it (SETUP), or a project rule refused the start (POLICY_GATE).
 */
export const NOT_COUNTED_FAILURE_CLASSES = ['HARNESS', 'SETUP', 'POLICY_GATE'] as const;
export type NotCountedFailureClass = (typeof NOT_COUNTED_FAILURE_CLASSES)[number];

/**
 * Every recorded code in a NOT_COUNTED_FAILURE_CLASSES class, Orbit's own and the source refusal codes alike. A failed
 * run recorded with one is not counted against its task's failure budget or its model tier (apiserver
 * common/run-not-counted.ts, in TypeScript, Prisma and SQL), so this list is read by code, not by text.
 */
export const NOT_COUNTED_FAILURE_CODES: readonly RecordedFailureCode[] = [
  ...SESSION_FAILURE_CODES.filter((code) => isNotCountedClass(SESSION_FAILURE_CODE_CLASSES[code])),
  ...SOURCE_REFUSAL_CODES.filter((code) => isNotCountedClass(SOURCE_REFUSAL_CLASSES[code])),
];

function isNotCountedClass(cls: SessionFailureClass): cls is NotCountedFailureClass {
  return (NOT_COUNTED_FAILURE_CLASSES as readonly string[]).includes(cls);
}

/**
 * The class of a recorded `failure_code` when that class is not counted (NOT_COUNTED_FAILURE_CLASSES), else null:
 * absent, unknown, UNCLASSIFIED, or a class that is the task's (a failed check, CHECK_MISMATCH).
 */
export function notCountedFailureClass(value: unknown): NotCountedFailureClass | null {
  if (isOrbitCode(value)) {
    const cls = SESSION_FAILURE_CODE_CLASSES[value];
    return isNotCountedClass(cls) ? cls : null;
  }
  if (isSourceRefusalCode(value)) {
    const cls = SOURCE_REFUSAL_CLASSES[value];
    return isNotCountedClass(cls) ? cls : null;
  }
  return null;
}

/**
 * The classes a card offers to run the same thing again for (Try again, Continue, Start it again, or an automatic
 * retry). A refused message gets the same refusal, and a project rule refuses an earlier start the same way.
 */
const NO_RETRY: ReadonlySet<SessionFailureClass> = new Set<SessionFailureClass>(['REQUEST', 'POLICY_GATE']);

/** A session's failure, as every session payload carries it (`failureReason`). */
export interface SessionFailureReason {
  /** Who acts next; null when nothing classifies the failure (the client draws the generic "This run failed"). */
  class: SessionFailureClass | null;
  /** The fact that decided the class: Orbit's code, the provider's kind or the source refusal code; the recorded code
   *  (`UNCLASSIFIED`) when nothing did; null for an old row that recorded none. */
  code: string | null;
  /** The provider's own words (`failure_said`), when it gave any. The full error text stays in `error`. */
  said: string | null;
  /** Whether running the same thing again can succeed: false for REQUEST and POLICY_GATE. */
  canRetry: boolean;
}

/** The columns the reason is derived from. Absent reads as null. */
export interface SessionFailureFacts {
  lastTurnOutcome?: string | null;
  error?: string | null;
  failureCode?: string | null;
  failureKind?: string | null;
  failureSaid?: string | null;
  sourceRefusalCode?: string | null;
}

/** The field that carries it on every session payload kind, beside the phase fields (contracts/session-state). */
export interface SessionFailureFields {
  failureReason: SessionFailureReason | null;
}

/** Their names, in the order the contract lists them. */
export const SESSION_FAILURE_FIELD_NAMES = ['failureReason'] as const;

function isOrbitCode(value: unknown): value is SessionFailureCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(SESSION_FAILURE_CODE_CLASSES, value);
}

function isSourceRefusalCode(value: unknown): value is SourceRefusalCode {
  return typeof value === 'string' && (SOURCE_REFUSAL_CODES as readonly string[]).includes(value);
}

/** A code a runner sent: one it may decide, else null (absent, unknown to this server, or the server's own). */
export function runnerFailureCode(value: unknown): SessionFailureCode | null {
  return isOrbitCode(value) && RUNNER_FAILURE_CODES.includes(value) ? value : null;
}

/** A stored code as a code this server knows, else null. */
export function parseRecordedFailureCode(value: unknown): RecordedFailureCode | null {
  if (value === UNCLASSIFIED_FAILURE || isOrbitCode(value) || isSourceRefusalCode(value)) return value;
  return null;
}

/**
 * The exact sentences older writers failed a session with before they recorded a code, for history. Only exact
 * sentences the server itself wrote: no engine's wording is read here (plan section 4, rule 1).
 */
const LEGACY_SENTENCES: ReadonlyArray<{ test: (error: string) => boolean; code: SessionFailureCode | RunFailureKind }> = [
  { test: (e) => e === 'runner offline', code: 'RUNNER_LOST' },
  { test: (e) => /^[a-z][a-z0-9-]* runtime not initialized$/u.test(e), code: 'RUNTIME_NOT_INITIALIZED' },
  { test: (e) => e.startsWith('Nothing answered this message across '), code: 'NO_ANSWER' },
  { test: (e) => e === 'The engine reported a failure but gave no reason.', code: 'REASON_MISSING' },
  { test: (e) => /^acceptance command exited -?\d+; expected -?\d+$/u.test(e), code: 'CHECK_MISMATCH' },
  { test: (e) => / did not finish preparing the checkout within \d+ minutes, so /u.test(e), code: 'ENGINE_START_TIMEOUT' },
  { test: (e) => e === 'run failed (sign-in expired)', code: RunFailureKind.CREDENTIAL_REFUSED },
];

function reason(cls: SessionFailureClass | null, code: string | null, said: string | null): SessionFailureReason {
  return { class: cls, code, said, canRetry: cls === null || !NO_RETRY.has(cls) };
}

/**
 * The failure a session's row carries, or null when it carries none: its last turn did not fail, or a revive cleared
 * the failure (error and code) since.
 *
 * Precedence (plan section 4, rule 4): the source refusal code, then Orbit's code, then the provider's kind, then the
 * exact legacy sentences, then nothing. `UNCLASSIFIED` is a writer saying it decided the failure and no code names it:
 * the provider's kind beside it still classifies it. An old row with no code at all also reads its error's legacy
 * markers when it has no kind, as every server decision reads it (runFailureKind); a row a current writer recorded is
 * classified by structured facts alone.
 */
export function sessionFailureReason(row: SessionFailureFacts): SessionFailureReason | null {
  if (row.lastTurnOutcome !== 'FAILED') return null;
  const recorded = row.failureCode ?? null;
  const error = row.error ?? null;
  if (recorded === null && error === null) return null;
  const said = row.failureSaid ?? null;
  if (isSourceRefusalCode(row.sourceRefusalCode)) {
    return reason(SOURCE_REFUSAL_CLASSES[row.sourceRefusalCode], row.sourceRefusalCode, said);
  }
  if (isSourceRefusalCode(recorded)) return reason(SOURCE_REFUSAL_CLASSES[recorded], recorded, said);
  if (isOrbitCode(recorded)) return reason(SESSION_FAILURE_CODE_CLASSES[recorded], recorded, said);
  const kind = parseRunFailureKind(row.failureKind) ?? (recorded === null ? legacyRunFailureKind(error) : null);
  if (kind) return reason(RUN_FAILURE_KIND_CLASSES[kind], kind, said);
  if (recorded === null && error !== null) {
    const legacy = LEGACY_SENTENCES.find((sentence) => sentence.test(error.trim()))?.code;
    if (legacy) {
      return reason(isOrbitCode(legacy) ? SESSION_FAILURE_CODE_CLASSES[legacy] : RUN_FAILURE_KIND_CLASSES[legacy], legacy, said);
    }
    const refused = /^([A-Z][A-Z_]+): /u.exec(error.trim())?.[1];
    if (isSourceRefusalCode(refused)) return reason(SOURCE_REFUSAL_CLASSES[refused], refused, said);
  }
  // Unclassified stays unclassified (rule 2): an unknown code a newer server stored reads as none here.
  return reason(null, recorded === UNCLASSIFIED_FAILURE ? UNCLASSIFIED_FAILURE : null, said);
}
