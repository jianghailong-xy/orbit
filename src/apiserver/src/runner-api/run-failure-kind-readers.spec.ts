import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import {
  HARNESS_FAILURE_CODES,
  NOT_COUNTED_FAILURE_CODES,
  notCountedFailureClass,
  RunFailureKind,
  USAGE_LIMIT_ERROR_MARKERS,
} from '@orbit/shared';
import { failureKindIs, failureKindIsNot, failureKindIsSql } from '../common/run-failure-kind-filter';
import { CLEARED_RUN_FAILURE, runFailureColumns } from './run-failure-columns';
import { movableFailure } from './subagent-run';
import { countedFilter, NOT_COUNTED_KINDS, notCountedCodeSql, notCountedSql, runNotCounted } from '../common/run-not-counted';

/**
 * The server's readers of a failure's kind (docs/routing-account-health-design.md §5.4): the columns a run's end
 * writes, the SubAgent move, and the SQL twins of runFailureKind. Each prefers the runner's kind and falls back to the
 * legacy markers for a runner that sends none (§10 Mixed versions).
 */

const CODEX_LIMIT = "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits.";
const SIGNED_OUT = 'Failed to authenticate: OAuth session expired and could not be refreshed';
const EDGE_BLOCK = 'Failed to authenticate. API Error: 403 Attention Required! | Cloudflare';
const CURSOR_PAYMENT = 'Cursor said: "Add a payment method to continue." The Cursor account needs this before the session can go on.';

test('runFailureColumns: a new runner\'s classification is stored, an old runner\'s absence is stored as nulls', () => {
  assert.deepEqual(
    runFailureColumns({ failure: { kind: 'CAPACITY', scope: 'model', said: 'Selected model is at capacity' }, admission: true }, true),
    { failureKind: 'CAPACITY', failureCode: 'UNCLASSIFIED', failureScope: 'model', failureSaid: 'Selected model is at capacity', admissionFailure: true },
  );
  assert.deepEqual(runFailureColumns({}, true), { ...CLEARED_RUN_FAILURE, failureCode: 'UNCLASSIFIED' },
    'an older runner sends none of the fields: the failure is recorded unclassified');
  assert.deepEqual(runFailureColumns({ failure: { kind: 'NEWER' }, admission: false }, true),
    { ...CLEARED_RUN_FAILURE, failureCode: 'UNCLASSIFIED', admissionFailure: false });
  assert.deepEqual(runFailureColumns({ failure: 'USAGE_LIMIT', admission: 'yes' }, true),
    { ...CLEARED_RUN_FAILURE, failureCode: 'UNCLASSIFIED' }, 'a malformed body stores nothing but the explicit unclassified');
  assert.deepEqual(runFailureColumns({ failure: { kind: 'CAPACITY' }, admission: true }, false), CLEARED_RUN_FAILURE,
    'only a failed end keeps a failure');
});

test('movableFailure: the runner\'s kind decides, the words decide only when it sent none', () => {
  // Old runner: today's text classes, unchanged.
  assert.equal(movableFailure(CODEX_LIMIT), 'USAGE_LIMIT');
  assert.equal(movableFailure('Selected model is at capacity. Please try a different model.'), 'AT_CAPACITY');
  assert.equal(movableFailure(SIGNED_OUT), 'AUTH_FAILED');
  assert.equal(movableFailure('Not logged in'), 'AUTH_FAILED');
  assert.equal(movableFailure(EDGE_BLOCK), null, 'a dropped connection is no sign-in');
  assert.equal(movableFailure('the build failed'), null);
  // New runner: the kind wins over the words.
  assert.equal(movableFailure('Kimi Code failed this turn (APIProviderOverloadedError)', { kind: 'CAPACITY' }), 'AT_CAPACITY');
  assert.equal(movableFailure(SIGNED_OUT, { kind: 'TRANSPORT' }), null);
  assert.equal(movableFailure(CODEX_LIMIT, { kind: 'REQUEST_REFUSED' }), null);
  // The account kinds move too (§7.3, phase 2); subagent-move.spec.ts covers every kind.
  assert.equal(movableFailure(CURSOR_PAYMENT, { kind: 'ACCOUNT_ACTION_REQUIRED' }), 'ACCOUNT_ACTION_REQUIRED');
  // A kind this server does not know reads through the words.
  assert.equal(movableFailure(CODEX_LIMIT, { kind: 'A_NEWER_KIND' }), 'USAGE_LIMIT');
});

test('failureKindIs: the stored kind, or no kind and a legacy marker', () => {
  const where = failureKindIs([RunFailureKind.USAGE_LIMIT]);
  assert.deepEqual(where, {
    OR: [
      { failureKind: { in: ['USAGE_LIMIT'] } },
      {
        failureKind: null,
        OR: USAGE_LIMIT_ERROR_MARKERS.map((marker) => ({ error: { contains: marker, mode: Prisma.QueryMode.insensitive } })),
      },
    ],
  });
});

test('failureKindIsNot keeps the runs with no kind and no error, which a negated match would drop', () => {
  const where = failureKindIsNot([RunFailureKind.USAGE_LIMIT]);
  const [classified, legacy] = where.OR as Prisma.SessionWhereInput[];
  assert.deepEqual(classified, { AND: [{ NOT: { failureKind: null } }, { failureKind: { notIn: ['USAGE_LIMIT'] } }] });
  assert.equal(legacy.failureKind, null);
  assert.deepEqual((legacy.OR as Prisma.SessionWhereInput[])[0], { error: null });
});

test('failureKindIsSql reads the column first and the markers only when it is null', () => {
  const sql = failureKindIsSql('s', [RunFailureKind.USAGE_LIMIT, RunFailureKind.CAPACITY]);
  // The kind's half is guarded, so the whole is never NULL for a run with no kind: a NOT of it still counts that run.
  assert.match(sql.sql, /^\(\(s\.failure_kind IS NOT NULL AND s\.failure_kind IN \(\?,\?\)\) OR \(s\.failure_kind IS NULL AND \(/);
  assert.deepEqual(sql.values, [
    'USAGE_LIMIT',
    'CAPACITY',
    ...USAGE_LIMIT_ERROR_MARKERS.map((marker) => `%${marker}%`),
    '%at capacity%',
  ]);
});

/**
 * The route history reads a usage-limit marker anywhere in a failed run's error, as its quotaFailure always did
 * (review of revision 1, point 2): a run whose marker sits past character 40 stays not counted for escalation.
 * Read through runNotCounted, the one definition escalation and the failure budget share (§7.4).
 */
test('route history: a usage-limit marker past character 40 still marks the run as not counted', () => {
  const late = `Nothing answered this message across 3 deliveries of it to the engine. It was left for a retry.\n\n${CODEX_LIMIT}`;
  const run = (failureKind: string | null, error: string | null, accountHealthEffect: string | null = null) =>
    runNotCounted({ failureKind, failureCode: null, error, accountHealthEffect });
  assert.ok(late.toLowerCase().indexOf('hit your usage limit') > 40, 'the fixture puts the marker past the opening');
  assert.equal(run(null, late), 'usage-limit');
  assert.equal(run(null, 'Turn failed: Selected model is at capacity.'), 'capacity');
  // Both markers in one text: the usage limit, which this history always checked first.
  assert.equal(run(null, `${CODEX_LIMIT} The model is at capacity too.`), 'usage-limit');
  // The runner's kind decides over the words.
  assert.equal(run('ACCOUNT_ACTION_REQUIRED', late), 'account');
  assert.equal(run('USAGE_LIMIT', 'Kimi Code failed this turn'), 'usage-limit');
  assert.equal(run('REQUEST_REFUSED', CODEX_LIMIT), null);
  // An ordinary failure counts, unless account health acted on it.
  assert.equal(run(null, 'Error: something broke'), null);
  assert.equal(run(null, 'Error: something broke', 'BLOCKED'), 'admission');
});

test('notCountedSql is runNotCounted for a failed run: every exempt kind, the legacy markers, and what health acted on', () => {
  const sql = notCountedSql('s');
  // A check that could not run first, whatever the run's state (check_unavailable is NOT NULL). Otherwise only a
  // failed run is asked, as readRunHistory asks; then the two kinds with legacy markers, the other exempt kinds by the
  // column alone, account health's own mark and Orbit's HARNESS codes. No part is NULL for a run with no kind.
  assert.match(sql.sql, /^\(s\.check_unavailable OR \(\(s\."finished_at" IS NOT NULL AND s\."end_reason" IS NULL AND s\."last_turn_outcome" IS NOT DISTINCT FROM 'FAILED'\) AND \(/);
  assert.match(sql.sql, / OR \(s\.failure_kind IS NOT NULL AND s\.failure_kind IN \(\?,\?,\?,\?\)\) OR s\.account_health_effect IS NOT NULL OR \(s\.failure_code IS NOT NULL AND s\.failure_code IN \([?,]+\)\)\)\)\)$/);
  assert.equal(runNotCounted({ checkUnavailable: true, failureKind: null, failureCode: null, error: null, accountHealthEffect: null }), 'check');
  const kinds = sql.values.filter((value) => (NOT_COUNTED_KINDS as string[]).includes(value as string));
  assert.deepEqual([...kinds].sort(), [...NOT_COUNTED_KINDS].sort(), 'each kind runNotCounted exempts, once');
  assert.deepEqual(sql.values.filter((value) => String(value).startsWith('%')), [
    ...USAGE_LIMIT_ERROR_MARKERS.map((marker) => `%${marker}%`), '%at capacity%',
  ]);
  for (const kind of NOT_COUNTED_KINDS) assert.notEqual(runNotCounted({ failureKind: kind, failureCode: null, error: null, accountHealthEffect: null }), null);
});

/**
 * A fault of Orbit's own, a machine or workspace that cannot run the task and a project rule's refusal are not counted,
 * in each of the three forms the one definition has (owner decision, 2026-12-17, extended to SETUP and POLICY_GATE):
 * read off the recorded code alone, with a failed task check and an unclassified failure still counted.
 */
test('a HARNESS, SETUP or POLICY_GATE code is not counted in runNotCounted, countedFilter and notCountedSql; a failed '
  + 'check still is', () => {
  const run = (failureCode: string | null, over: { failureKind?: string; accountHealthEffect?: string } = {}) =>
    runNotCounted({ failureKind: null, error: 'Error: something broke', accountHealthEffect: null, failureCode, ...over });
  for (const code of HARNESS_FAILURE_CODES) assert.equal(run(code), 'harness', code);
  for (const code of ['ENGINE_NOT_INSTALLED', 'RUNNER_TOO_OLD', 'WORK_DIR_UNUSABLE', 'CHECK_TOOL_MISSING', 'SOURCE_AUTHORITY_UNREACHABLE']) {
    assert.equal(run(code), 'setup', code);
  }
  for (const code of ['DEPENDENCY_BASE_NOT_LANDED', 'FORK_IN_BOUND_PROJECT']) assert.equal(run(code), 'policy-gate', code);
  for (const code of NOT_COUNTED_FAILURE_CODES) assert.notEqual(run(code), null, code);
  for (const code of ['CHECK_MISMATCH', 'UNCLASSIFIED', 'A_NEWER_CODE', null]) {
    assert.equal(run(code), null, `${code} counts`);
  }
  // A reason the run already had keeps its name, so what is replaced on another account still is.
  assert.equal(run('ENGINE_EXITED', { accountHealthEffect: 'SUSPECT' }), 'admission');
  assert.equal(run('ENGINE_EXITED', { failureKind: 'TRANSPORT' }), 'transport');

  // The Prisma form keeps a run with no code: `notIn` alone is not true of a NULL.
  const byCode = (countedFilter().AND as Prisma.SessionWhereInput[])[1];
  assert.deepEqual(byCode, { OR: [{ failureCode: null }, { failureCode: { notIn: [...NOT_COUNTED_FAILURE_CODES] } }] });

  // The SQL form: the same codes, guarded so that it is never NULL for a run with no code.
  const sql = notCountedCodeSql('s');
  assert.match(sql.sql, /^\(s\.failure_code IS NOT NULL AND s\.failure_code IN \([?,]+\)\)$/);
  assert.deepEqual(sql.values, [...NOT_COUNTED_FAILURE_CODES]);
  const whole = notCountedSql('s');
  // The third parenthesis closes the check_unavailable OR that wraps the failed-run clause.
  assert.ok(whole.sql.endsWith(` OR ${sql.sql})))`), 'notCountedSql excuses exactly those codes');
  assert.deepEqual(whole.values.slice(-NOT_COUNTED_FAILURE_CODES.length), [...NOT_COUNTED_FAILURE_CODES]);
  for (const code of NOT_COUNTED_FAILURE_CODES) assert.notEqual(notCountedFailureClass(code), null, code);
  assert.ok(!whole.values.includes('CHECK_MISMATCH'));
});
