import { describe, expect, it } from 'vitest';

import { RunFailureKind } from './runFailureKind';
import {
  HARNESS_FAILURE_CODES,
  isHarnessFailureCode,
  NOT_COUNTED_FAILURE_CODES,
  notCountedFailureClass,
  parseRecordedFailureCode,
  RUN_FAILURE_KIND_CLASSES,
  RUNNER_FAILURE_CODES,
  runnerFailureCode,
  SESSION_FAILURE_CLASSES,
  SESSION_FAILURE_CODE_CLASSES,
  SESSION_FAILURE_CODES,
  type SessionFailureClass,
  sessionFailureReason,
  SOURCE_REFUSAL_CLASSES,
  UNCLASSIFIED_FAILURE,
} from './sessionFailureReason';
import { SOURCE_REFUSAL_CODES } from './source';

/**
 * The classification table of the session failure reasons plan (section 4): every code, every provider failure kind
 * and every source refusal code, each with the class it is in. A code, kind or refusal code added without a row here
 * fails the coverage tests below, and a row that disagrees with the shared tables fails the mapping tests.
 */
const TABLE: Array<{ source: 'code' | 'kind' | 'refusal'; value: string; class: SessionFailureClass }> = [
  { source: 'code', value: 'ENGINE_START_TIMEOUT', class: 'HARNESS' },
  { source: 'code', value: 'ENGINE_EXITED', class: 'HARNESS' },
  { source: 'code', value: 'ENGINE_PROTOCOL', class: 'HARNESS' },
  { source: 'code', value: 'RUNTIME_NOT_INITIALIZED', class: 'HARNESS' },
  { source: 'code', value: 'RUNNER_LOST', class: 'HARNESS' },
  { source: 'code', value: 'NO_ANSWER', class: 'HARNESS' },
  { source: 'code', value: 'CHECK_INTERRUPTED', class: 'HARNESS' },
  { source: 'code', value: 'REASON_MISSING', class: 'HARNESS' },
  { source: 'code', value: 'ENGINE_START_FAILED', class: 'HARNESS' },
  { source: 'code', value: 'ENGINE_STATE_UNUSABLE', class: 'HARNESS' },
  { source: 'code', value: 'APPROVAL_GATE_LOST', class: 'HARNESS' },
  { source: 'code', value: 'EVENTS_GIVEN_UP', class: 'HARNESS' },
  { source: 'code', value: 'RUNNER_LINK_FAILED', class: 'HARNESS' },
  { source: 'code', value: 'ENGINE_NOT_INSTALLED', class: 'SETUP' },
  { source: 'code', value: 'RUNNER_TOO_OLD', class: 'SETUP' },
  { source: 'code', value: 'WORK_DIR_UNUSABLE', class: 'SETUP' },
  { source: 'code', value: 'CHECK_TOOL_MISSING', class: 'SETUP' },
  { source: 'code', value: 'SETTINGS_NOT_ENFORCEABLE', class: 'SETUP' },
  { source: 'code', value: 'CONVERSATION_NOT_RESUMABLE', class: 'SETUP' },
  { source: 'code', value: 'CHECK_MISMATCH', class: 'TASK_CHECK' },
  { source: 'code', value: 'ORBIT_MODELS_CREDIT_NONE', class: 'PROVIDER_LIMIT' },
  { source: 'code', value: 'ORBIT_MODELS_CREDIT_USED_UP', class: 'PROVIDER_LIMIT' },
  { source: 'code', value: 'ORBIT_MODELS_CREDIT_ENDED', class: 'PROVIDER_LIMIT' },
  { source: 'code', value: 'ORBIT_MODELS_CREDIT_HELD', class: 'PROVIDER_LIMIT' },
  { source: 'code', value: 'ORBIT_MODELS_FREE_DAILY_LIMIT', class: 'PROVIDER_LIMIT' },
  { source: 'code', value: 'ORBIT_MODELS_BALANCE_EMPTY', class: 'PROVIDER_LIMIT' },
  { source: 'code', value: 'ORBIT_MODELS_MONTHLY_LIMIT', class: 'PROVIDER_LIMIT' },
  { source: 'kind', value: 'USAGE_LIMIT', class: 'PROVIDER_LIMIT' },
  { source: 'kind', value: 'CAPACITY', class: 'PROVIDER_UNAVAILABLE' },
  { source: 'kind', value: 'TRANSPORT', class: 'PROVIDER_UNAVAILABLE' },
  { source: 'kind', value: 'CREDENTIAL_REFUSED', class: 'AUTH' },
  { source: 'kind', value: 'ACCOUNT_ACTION_REQUIRED', class: 'AUTH' },
  { source: 'kind', value: 'ACCESS_DENIED', class: 'AUTH' },
  { source: 'kind', value: 'REQUEST_REFUSED', class: 'REQUEST' },
  { source: 'refusal', value: 'PROJECT_CODEBASE_UNBOUND', class: 'SETUP' },
  { source: 'refusal', value: 'BASE_REPO_MISMATCH', class: 'SETUP' },
  { source: 'refusal', value: 'SOURCE_AUTHORITY_UNREACHABLE', class: 'SETUP' },
  { source: 'refusal', value: 'SOURCE_REMOTE_MISSING', class: 'SETUP' },
  { source: 'refusal', value: 'SOURCE_WORK_DIR_NOT_GIT', class: 'SETUP' },
  { source: 'refusal', value: 'BASE_REF_NOT_FOUND', class: 'SETUP' },
  { source: 'refusal', value: 'BASE_SHA_UNAVAILABLE', class: 'SETUP' },
  { source: 'refusal', value: 'DEPENDENCY_BASE_NOT_LANDED', class: 'POLICY_GATE' },
  { source: 'refusal', value: 'WORKTREE_REQUIRED', class: 'SETUP' },
  { source: 'refusal', value: 'CHECKOUT_FAILED', class: 'SETUP' },
  { source: 'refusal', value: 'SOURCE_PROTOCOL_UNSUPPORTED', class: 'SETUP' },
  { source: 'refusal', value: 'SOURCE_PIN_IMMUTABLE', class: 'SETUP' },
  { source: 'refusal', value: 'CODEBASE_AUTHORITY_INVALID', class: 'SETUP' },
  { source: 'refusal', value: 'FORK_SOURCE_NOT_REACHABLE', class: 'SETUP' },
  { source: 'refusal', value: 'FORK_IN_BOUND_PROJECT', class: 'POLICY_GATE' },
];

const rows = (source: 'code' | 'kind' | 'refusal') => TABLE.filter((row) => row.source === source);
const failed = { lastTurnOutcome: 'FAILED', error: 'the words it failed with' };

describe('session failure classification table', () => {
  it('has a row for every code, every failure kind and every source refusal code, and nothing else', () => {
    expect(rows('code').map((r) => r.value)).toEqual(SESSION_FAILURE_CODES);
    expect(rows('kind').map((r) => r.value).sort()).toEqual(Object.values(RunFailureKind).sort());
    expect(rows('refusal').map((r) => r.value)).toEqual([...SOURCE_REFUSAL_CODES]);
  });

  it('uses every class, and only the eight classes', () => {
    expect(new Set(TABLE.map((r) => r.class))).toEqual(new Set(SESSION_FAILURE_CLASSES));
    expect(SESSION_FAILURE_CLASSES).toHaveLength(8);
  });

  it('maps each code, kind and refusal code to its class in the shared tables', () => {
    for (const row of TABLE) {
      const table: Record<string, SessionFailureClass> = row.source === 'code'
        ? SESSION_FAILURE_CODE_CLASSES
        : row.source === 'kind' ? RUN_FAILURE_KIND_CLASSES : SOURCE_REFUSAL_CLASSES;
      expect(table[row.value], row.value).toBe(row.class);
    }
  });

  it('derives each row\'s class from the column a writer records it in', () => {
    for (const row of TABLE) {
      const facts = row.source === 'code'
        ? { ...failed, failureCode: row.value }
        : row.source === 'kind'
          ? { ...failed, failureCode: UNCLASSIFIED_FAILURE, failureKind: row.value, failureSaid: 'the provider said so' }
          : { ...failed, failureCode: row.value, sourceRefusalCode: row.value };
      const got = sessionFailureReason(facts);
      expect(got?.class, row.value).toBe(row.class);
      expect(got?.code, row.value).toBe(row.value);
      expect(got?.canRetry, row.value).toBe(row.class !== 'REQUEST' && row.class !== 'POLICY_GATE');
      expect(got?.said, row.value).toBe(row.source === 'kind' ? 'the provider said so' : null);
    }
  });
});

describe('sessionFailureReason', () => {
  it('is null for a session whose last turn did not fail, and for a revived one', () => {
    expect(sessionFailureReason({ lastTurnOutcome: 'ANSWERED', error: null })).toBeNull();
    expect(sessionFailureReason({ lastTurnOutcome: null, failureCode: 'RUNNER_LOST', error: 'runner offline' })).toBeNull();
    // A revive clears the error and the code; the last outcome stays until the next turn settles.
    expect(sessionFailureReason({ lastTurnOutcome: 'FAILED', error: null, failureCode: null })).toBeNull();
  });

  it('keeps an explicit unclassified unclassified: never HARNESS, and retry stays offered', () => {
    expect(sessionFailureReason({ ...failed, failureCode: UNCLASSIFIED_FAILURE }))
      .toEqual({ class: null, code: UNCLASSIFIED_FAILURE, said: null, canRetry: true });
    // A recorded code is classified by structured facts alone: the error's text is not read.
    expect(sessionFailureReason({ lastTurnOutcome: 'FAILED', error: 'Failed to authenticate', failureCode: UNCLASSIFIED_FAILURE })?.class)
      .toBeNull();
  });

  it('follows the precedence: source refusal, code, kind, legacy sentence, none', () => {
    expect(sessionFailureReason({ ...failed, sourceRefusalCode: 'DEPENDENCY_BASE_NOT_LANDED', failureCode: 'ENGINE_EXITED' })?.class)
      .toBe('POLICY_GATE');
    expect(sessionFailureReason({ ...failed, failureCode: 'ENGINE_EXITED', failureKind: 'USAGE_LIMIT' })?.class).toBe('HARNESS');
    expect(sessionFailureReason({ ...failed, failureCode: UNCLASSIFIED_FAILURE, failureKind: 'USAGE_LIMIT' })?.class)
      .toBe('PROVIDER_LIMIT');
    expect(sessionFailureReason({ lastTurnOutcome: 'FAILED', error: 'runner offline', failureKind: 'CAPACITY' })?.class)
      .toBe('PROVIDER_UNAVAILABLE');
  });

  it('reads an old row with no code through the exact sentences its writer used', () => {
    const legacy = (error: string) => sessionFailureReason({ lastTurnOutcome: 'FAILED', error });
    expect(legacy('runner offline')).toEqual({ class: 'HARNESS', code: 'RUNNER_LOST', said: null, canRetry: true });
    expect(legacy('codex runtime not initialized')?.code).toBe('RUNTIME_NOT_INITIALIZED');
    expect(legacy('acceptance command exited 1; expected 0')?.class).toBe('TASK_CHECK');
    expect(legacy('The engine reported a failure but gave no reason.')?.code).toBe('REASON_MISSING');
    expect(legacy('Nothing answered this message across 3 deliveries of it to the engine. It was left for a retry.')?.code)
      .toBe('NO_ANSWER');
    expect(legacy('run failed (sign-in expired)')?.class).toBe('AUTH');
    expect(legacy('FORK_IN_BOUND_PROJECT: the project binds a codebase')?.class).toBe('POLICY_GATE');
    // The legacy markers every server decision reads an old row by.
    expect(legacy('You\'ve hit your usage limit')?.class).toBe('PROVIDER_LIMIT');
    expect(legacy('Let me write a script.')).toEqual({ class: null, code: null, said: null, canRetry: true });
  });

  it('reads a code it does not know as none, and never throws on one', () => {
    expect(sessionFailureReason({ ...failed, failureCode: 'A_NEWER_CODE' }))
      .toEqual({ class: null, code: null, said: null, canRetry: true });
    expect(parseRecordedFailureCode('A_NEWER_CODE')).toBeNull();
    expect(parseRecordedFailureCode('WORKTREE_REQUIRED')).toBe('WORKTREE_REQUIRED');
    expect(parseRecordedFailureCode(UNCLASSIFIED_FAILURE)).toBe(UNCLASSIFIED_FAILURE);
  });

  it('takes from a runner only the codes a runner decides', () => {
    for (const code of SESSION_FAILURE_CODES) {
      expect(runnerFailureCode(code), code).toBe(RUNNER_FAILURE_CODES.includes(code) ? code : null);
    }
    for (const value of ['A_NEWER_CODE', 'UNCLASSIFIED', 'constructor', '', null, undefined, 7, { code: 'ENGINE_EXITED' }]) {
      expect(runnerFailureCode(value)).toBeNull();
    }
    // The server's own: a runner cannot say a check disagreed or that it was itself lost.
    expect(runnerFailureCode('CHECK_MISMATCH')).toBeNull();
    expect(runnerFailureCode('RUNNER_LOST')).toBeNull();
  });

  it('lists the HARNESS codes off the one class table', () => {
    expect([...HARNESS_FAILURE_CODES].sort()).toEqual([
      'APPROVAL_GATE_LOST', 'CHECK_INTERRUPTED', 'ENGINE_EXITED', 'ENGINE_PROTOCOL', 'ENGINE_START_FAILED',
      'ENGINE_START_TIMEOUT', 'ENGINE_STATE_UNUSABLE', 'EVENTS_GIVEN_UP', 'NO_ANSWER', 'REASON_MISSING',
      'RUNNER_LINK_FAILED', 'RUNNER_LOST', 'RUNTIME_NOT_INITIALIZED',
    ]);
    for (const code of SESSION_FAILURE_CODES) {
      expect(isHarnessFailureCode(code), code).toBe(SESSION_FAILURE_CODE_CLASSES[code] === 'HARNESS');
    }
    // A failed task check is the task's, and an unclassified failure is nobody's yet.
    expect(isHarnessFailureCode('CHECK_MISMATCH')).toBe(false);
    for (const value of [UNCLASSIFIED_FAILURE, 'A_NEWER_CODE', 'constructor', '', null, undefined, 7]) {
      expect(isHarnessFailureCode(value)).toBe(false);
    }
  });

  it('lists the codes not counted against a task off both class tables: every HARNESS, SETUP and POLICY_GATE code', () => {
    const expected = [
      ...SESSION_FAILURE_CODES.filter((code) => ['HARNESS', 'SETUP', 'POLICY_GATE'].includes(SESSION_FAILURE_CODE_CLASSES[code])),
      ...SOURCE_REFUSAL_CODES.filter((code) => ['SETUP', 'POLICY_GATE'].includes(SOURCE_REFUSAL_CLASSES[code])),
    ];
    expect([...NOT_COUNTED_FAILURE_CODES].sort()).toEqual([...expected].sort());
    // Every source refusal code is SETUP or POLICY_GATE today, so every refused start is excused.
    expect(SOURCE_REFUSAL_CODES.every((code) => NOT_COUNTED_FAILURE_CODES.includes(code))).toBe(true);
    for (const code of SESSION_FAILURE_CODES) {
      const cls = SESSION_FAILURE_CODE_CLASSES[code];
      expect(notCountedFailureClass(code), code).toBe(['HARNESS', 'SETUP', 'POLICY_GATE'].includes(cls) ? cls : null);
    }
    for (const code of SOURCE_REFUSAL_CODES) expect(notCountedFailureClass(code), code).toBe(SOURCE_REFUSAL_CLASSES[code]);
    // A failed task check is the task's, and an unclassified failure is nobody's yet.
    expect(notCountedFailureClass('CHECK_MISMATCH')).toBeNull();
    for (const value of [UNCLASSIFIED_FAILURE, 'A_NEWER_CODE', 'constructor', '', null, undefined, 7]) {
      expect(notCountedFailureClass(value)).toBeNull();
    }
  });
});
