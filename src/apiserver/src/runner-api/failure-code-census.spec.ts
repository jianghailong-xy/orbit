import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { parseRecordedFailureCode, SESSION_FAILURE_CODES, UNCLASSIFIED_FAILURE } from '@orbit/shared';

import { failureCodeOf } from './run-failure-columns';

/**
 * The census of the places that fail a session (the session failure reasons plan, section 3, and follow-up T4): every
 * one records a failure code, or the explicit UNCLASSIFIED, beside the FAILED it writes.
 *
 * It is checked both ways, like engine-session-census.spec.ts:
 *
 *   1. every line in the server's source that writes a FAILED outcome onto a turn or a session's copy of it is a site
 *      listed below, or a line listed as no such write — so a new writer cannot fail a session without being added
 *      here with the code it records;
 *   2. every site's code is still in its file, next to its write — so deleting a writer's code turns this red;
 *   3. each of the plan's nine writers names the sites it writes through, and every site belongs to one.
 *
 * The type system carries the rest: recordCarryingTurnOutcome takes a FAILED outcome only with a code, the reaper's
 * carryingTurn only with a code, and failureCodeOf answers a code for every input (checked last).
 */

const SRC = path.resolve(__dirname, '../../src');

/** A line that writes a FAILED outcome on a turn or a session: what the census finds. */
const FAILED_WRITE = new RegExp([
  String.raw`\blastTurnOutcome: (?:'FAILED'|turnOutcome\b|carrying\.outcome\b)`,
  String.raw`\boutcome: (?:'FAILED'|turnEnd\.outcome\b)`,
  String.raw`data: \{ outcome,`,
  String.raw`recordCarryingTurnOutcome\(tx, [\w.]+, 'FAILED'`,
  String.raw`carryingTurn: \{ outcome: 'FAILED'`,
].join('|'), 'u');

interface Site {
  /** The write, as its line reads, trimmed. */
  write: string;
  /** The code it records, as the source reads it, within `within` lines of the write (either side). */
  code: string;
  within: number;
}

/** Every site that writes a FAILED outcome, by file, with the code it records. */
const SITES: Record<string, Record<string, Site>> = {
  'runner-api/runner-api.controller.ts': {
    turnRow: {
      write: 'outcome: turnEnd.outcome,',
      code: "failureCode: turnEnd.outcome === 'FAILED' ? failureCodeOf(failureBody, failureDecision) : null,",
      within: 3,
    },
    // The park: the code rides in the failure columns of the same write, decided once above with the turn's.
    sessionPark: {
      write: '...(turnOutcome ? { lastTurnOutcome: turnOutcome } : {}),',
      code: '...runFailureColumns(failureBody, true, failureDecision),',
      within: 50,
    },
    // The park matched nothing (its session being ended): the copy is written alone, with its code.
    sessionCopyAlone: {
      write: '...(turnOutcome ? { lastTurnOutcome: turnOutcome } : {}),',
      code: "...(turnOutcome === 'FAILED' ? { failureCode: failureCodeOf(failureBody, failureDecision) } : {}),",
      within: 2,
    },
    checkMismatch: {
      write: 'outcome: turnEnd.outcome,',
      code: "? 'CHECK_MISMATCH'",
      within: 30,
    },
    checkNotComparable: {
      write: 'outcome: turnEnd.outcome,',
      code: "? (dto.status === RunStatus.SUCCEEDED ? 'RUNNER_TOO_OLD' : 'CHECK_INTERRUPTED')",
      within: 30,
    },
    noAnswer: {
      write: 'outcome: turnEnd.outcome,',
      code: ": swallowed ? 'NO_ANSWER' : null,",
      within: 30,
    },
    reasonMissing: {
      write: 'outcome: turnEnd.outcome,',
      code: ": failureText === NO_FAILURE_REASON ? 'REASON_MISSING' : null,",
      within: 30,
    },
    undelivered: {
      write: 'outcome: turnEnd.outcome,',
      code: "? 'ENGINE_PROTOCOL'",
      within: 30,
    },
    releaseSession: {
      write: "...(engineFailed ? { lastTurnOutcome: 'FAILED' } : cutOffTurn ? { lastTurnOutcome: 'CANCELLED' } : {}),",
      code: '...(failureReported ? {} : releaseFailure),',
      within: 12,
    },
    releaseTurn: {
      write: "await recordCarryingTurnOutcome(tx, carrying, 'FAILED', dto.error ?? null, releaseFailure.failureCode ?? UNCLASSIFIED_FAILURE);",
      code: 'releaseFailure.failureCode ?? UNCLASSIFIED_FAILURE',
      within: 0,
    },
    releaseRefusedCheckout: {
      write: "...(engineFailed ? { lastTurnOutcome: 'FAILED' } : cutOffTurn ? { lastTurnOutcome: 'CANCELLED' } : {}),",
      code: 'decided: failedRun ? readDispatchRefusal(dto.error, current)?.code ?? null : null,',
      within: 40,
    },
  },
  'realtime/reaper.service.ts': {
    runnerOffline: {
      write: "carryingTurn: { outcome: 'FAILED', orLatest: false, failureCode: 'RUNNER_LOST' },",
      code: "failureCode: 'RUNNER_LOST'",
      within: 0,
    },
    checkoutNotPrepared: {
      write: "carryingTurn: { outcome: 'FAILED', orLatest: false, failureCode: 'ENGINE_START_TIMEOUT' },",
      code: "failureCode: 'ENGINE_START_TIMEOUT'",
      within: 0,
    },
    runtimeNotInitialized: {
      write: "carryingTurn: { outcome: 'FAILED', orLatest: false, failureCode: 'RUNTIME_NOT_INITIALIZED' },",
      code: "failureCode: 'RUNTIME_NOT_INITIALIZED'",
      within: 0,
    },
    apiErrorBackstop: {
      write: "carryingTurn: { outcome: 'FAILED', orLatest: true, failureCode: UNCLASSIFIED_FAILURE },",
      code: 'failureCode: UNCLASSIFIED_FAILURE',
      within: 0,
    },
    // forceFinalize's own writes, which every decision above reaches: the code its carryingTurn names.
    forceFinalizeHold: {
      write: '...(carrying ? { lastTurnOutcome: carrying.outcome } : {}),',
      code: "...(carrying?.outcome === 'FAILED' ? { failureCode: carrying.failureCode } : {}),",
      within: 2,
    },
    forceFinalizeTurn: {
      write: "await recordCarryingTurnOutcome(tx, carryingTurnId, 'FAILED', opts.failureDetail ?? reason, carrying.failureCode);",
      code: 'carrying.failureCode);',
      within: 0,
    },
    // A message bounced off a quiet runner fails its turn, never its session.
    bouncedTurn: {
      write: "status: 'ANSWERED', answeredAt: now, outcome: 'FAILED', error: RUNNER_UNREACHABLE_BOUNCE_ERROR,",
      code: "failureCode: 'RUNNER_LOST',",
      within: 3,
    },
  },
  'projects/session-source.ts': {
    refusedSession: {
      write: "lastTurnOutcome: 'FAILED',",
      code: 'failureCode: refusal.code,',
      within: 4,
    },
    refusedTurn: {
      write: "if (carrying) await recordCarryingTurnOutcome(tx, carrying, 'FAILED', error, code);",
      code: "'FAILED', error, code);",
      within: 0,
    },
  },
  'common/carrying-turn.ts': {
    // The one turn write every release goes through: a FAILED outcome with its caller's code, anything else none.
    record: {
      write: "data: { outcome, error, failureCode: outcome === 'FAILED' ? failureCode ?? null : null },",
      code: "failureCode: outcome === 'FAILED' ? failureCode ?? null : null",
      within: 0,
    },
  },
};

/** Lines the pattern finds that write no FAILED onto a turn or a session, each with why. */
const NOT_A_WRITE: Record<string, Record<string, string>> = {
  'common/session-failure-copy.ts': {
    "reason: sessionFailureReason({ ...row, lastTurnOutcome: 'FAILED' }),": 'reads the class of a session its caller knows failed',
  },
  'common/transaction-retry.ts': { "notify(options.onOutcome, { ...base, outcome: 'FAILED' });": 'a transaction retry\'s own outcome' },
  'common/carrying-turn.ts': { "outcome: 'FAILED',": 'the overload\'s parameter type, which takes the code beside it' },
  'common/session-failure-words.ts': { "where: { sessionId, outcome: 'FAILED' }, orderBy: { seq: 'desc' }, select: { id: true },": 'a read' },
  'tasks/task-failure-to-creator.ts': { "where: { sessionId: runSessionId, outcome: 'FAILED' },": 'a read' },
  'email/resend.client.ts': {
    "| { outcome: 'FAILED'; status: number; error: string };": 'an email send result',
    "return { outcome: 'FAILED', status, error };": 'an email send result',
  },
  'projects/landing-hold.ts': {
    "FAILED: { outcome: 'FAILED' },": 'how a hold on a branch ended, not a turn',
    "CONFLICT: { outcome: 'FAILED', reason: 'CONFLICT' },": 'how a hold on a branch ended, not a turn',
  },
  'projects/criterion-check-ended.ts': { "outcome: 'FAILED',": 'a criterion confirmation, not a turn' },
  'runner-api/runner-api.controller.ts': { "where: { sessionId, outcome: 'FAILED' },": 'a read' },
  'runner-api/turn-outcome.ts': {
    "if (input.acceptanceFailure) return { outcome: 'FAILED', error: input.acceptanceFailure };": 'the decision the turn row site writes',
    "? { outcome: 'FAILED', error: input.failureError }": 'the decision the turn row site writes',
  },
  'realtime/reaper.service.ts': {
    "| { outcome: 'FAILED'; orLatest: boolean; failureCode: RecordedFailureCode }": 'the option\'s type, which takes the code',
  },
  'realtime/unreachable-conversation.ts': { "outcome: 'FAILED',": 'BOUNCED_TURN_WHERE, a filter' },
  'sessions/session-request.ts': { "outcome: 'FAILED',": 'lostDelivery\'s filter, a read' },
};

/** The plan's section 3 writers, each with the sites it fails a session through. */
const WRITERS: Record<string, Array<[file: string, site: string]>> = {
  '1. a failed turn': [
    ['runner-api/runner-api.controller.ts', 'turnRow'],
    ['runner-api/runner-api.controller.ts', 'sessionPark'],
    ['runner-api/runner-api.controller.ts', 'sessionCopyAlone'],
    ['runner-api/runner-api.controller.ts', 'reasonMissing'],
    ['runner-api/runner-api.controller.ts', 'undelivered'],
  ],
  '2. the task\'s command returned the wrong code': [['runner-api/runner-api.controller.ts', 'checkMismatch']],
  '3. the command\'s result could not be compared': [['runner-api/runner-api.controller.ts', 'checkNotComparable']],
  '4. a message delivered 3 times with no answer': [['runner-api/runner-api.controller.ts', 'noAnswer']],
  '5. a run ended by the runner': [
    ['runner-api/runner-api.controller.ts', 'releaseSession'],
    ['runner-api/runner-api.controller.ts', 'releaseTurn'],
    ['runner-api/runner-api.controller.ts', 'releaseRefusedCheckout'],
  ],
  '6. the runner went silent': [
    ['realtime/reaper.service.ts', 'runnerOffline'],
    ['realtime/reaper.service.ts', 'bouncedTurn'],
  ],
  '7. the engine never reported a session id': [
    ['realtime/reaper.service.ts', 'runtimeNotInitialized'],
    ['realtime/reaper.service.ts', 'checkoutNotPrepared'],
  ],
  '8. an older runner\'s API-error backstop': [['realtime/reaper.service.ts', 'apiErrorBackstop']],
  '9. the starting commit refused': [
    ['projects/session-source.ts', 'refusedSession'],
    ['projects/session-source.ts', 'refusedTurn'],
  ],
  // The release every reaper decision and every runner release goes through.
  'shared: the reaper\'s release and the carrying turn': [
    ['realtime/reaper.service.ts', 'forceFinalizeHold'],
    ['realtime/reaper.service.ts', 'forceFinalizeTurn'],
    ['common/carrying-turn.ts', 'record'],
  ],
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === 'test-support' ? [] : sourceFiles(full);
    return name.endsWith('.ts') && !name.endsWith('.spec.ts') && !name.includes('fixture') ? [full] : [];
  });
}

/** Whether `site`'s code is within its distance of the write on line `at`. */
function codeNear(lines: readonly string[], at: number, site: Site): boolean {
  return lines.slice(Math.max(0, at - site.within), at + site.within + 1).some((line) => line.includes(site.code));
}

const read = (rel: string) => readFileSync(path.join(SRC, rel), 'utf8').split('\n');

test('every line that writes a FAILED outcome is a census site or a listed non-write', () => {
  const unaccounted: string[] = [];
  let found = 0;
  for (const file of sourceFiles(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    const lines = readFileSync(file, 'utf8').split('\n').map((line) => line.trim());
    lines.forEach((trimmed, index) => {
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || !FAILED_WRITE.test(trimmed)) return;
      found += 1;
      // A site of this file whose write this line is, with its code beside THIS line: a copy of a write without one
      // is unaccounted.
      const isSite = Object.values(SITES[rel] ?? {}).some((site) => site.write === trimmed && codeNear(lines, index, site));
      if (!isSite && !(trimmed in (NOT_A_WRITE[rel] ?? {}))) unaccounted.push(`${rel}:${index + 1}: ${trimmed}`);
    });
  }
  assert.ok(found > 0, 'the scan found nothing: its pattern no longer matches the source');
  assert.deepEqual(unaccounted, [],
    'a FAILED is written here with no census site: record a failure code (or UNCLASSIFIED) beside it and list it');
});

test('every census site still records its code beside its write', () => {
  for (const [rel, sites] of Object.entries(SITES)) {
    const lines = read(rel).map((line) => line.trim());
    for (const [name, site] of Object.entries(sites)) {
      const writes = lines.flatMap((line, index) => (line === site.write ? [index] : []));
      assert.ok(writes.length > 0, `${rel} ${name}: its write is gone — "${site.write}"`);
      const near = writes.some((at) => codeNear(lines, at, site));
      assert.ok(near, `${rel} ${name}: no code within ${site.within} lines of its write — "${site.code}"`);
    }
  }
  for (const [rel, lines] of Object.entries(NOT_A_WRITE)) {
    const source = read(rel).map((line) => line.trim());
    for (const line of Object.keys(lines)) assert.ok(source.includes(line), `${rel}: stale non-write "${line}"`);
  }
});

test('each of the plan\'s nine writers names its sites, and every site belongs to a writer', () => {
  assert.equal(Object.keys(WRITERS).filter((name) => /^\d\./u.test(name)).length, 9);
  const used = new Set<string>();
  for (const [writer, sites] of Object.entries(WRITERS)) {
    assert.ok(sites.length > 0, writer);
    for (const [file, site] of sites) {
      assert.ok(SITES[file]?.[site], `${writer}: ${file} ${site} is not a census site`);
      used.add(`${file} ${site}`);
    }
  }
  for (const [file, sites] of Object.entries(SITES)) {
    for (const site of Object.keys(sites)) assert.ok(used.has(`${file} ${site}`), `${file} ${site} belongs to no writer`);
  }
});

test('the codes the census sites name are codes the classifier knows', () => {
  const named = Object.values(SITES).flatMap((sites) => Object.values(sites))
    .flatMap((site) => [...site.code.matchAll(/'([A-Z_]+)'/gu)].map((m) => m[1]!))
    .filter((value) => value !== 'FAILED');
  assert.ok(named.length >= 8);
  for (const code of named) assert.ok(parseRecordedFailureCode(code), `${code} is not a code sessionFailureReason knows`);
});

test('failureCodeOf answers a code for every failure, the explicit unclassified included', () => {
  // The server's decision wins over the runner's code, which wins over what the server only saw.
  assert.equal(failureCodeOf({ failureCode: 'ENGINE_EXITED' }, { decided: 'CHECK_MISMATCH' }), 'CHECK_MISMATCH');
  assert.equal(failureCodeOf({ failureCode: 'ENGINE_EXITED' }, { otherwise: 'REASON_MISSING' }), 'ENGINE_EXITED');
  assert.equal(failureCodeOf({}, { otherwise: 'REASON_MISSING' }), 'REASON_MISSING');
  assert.equal(failureCodeOf({}), UNCLASSIFIED_FAILURE);
  for (const code of [...SESSION_FAILURE_CODES, 'A_NEWER_CODE', '', null, 42, { kind: 'x' }]) {
    const recorded = failureCodeOf({ failureCode: code });
    assert.ok(recorded !== null && parseRecordedFailureCode(recorded), `${String(code)} recorded ${recorded}`);
  }
});
