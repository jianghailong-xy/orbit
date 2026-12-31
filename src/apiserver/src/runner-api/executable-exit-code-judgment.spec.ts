import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// The owner decision of 2026-12-17 limits exit-code judgment to ordinary exits and legacy reports.
const API = path.resolve(__dirname, '../..');
const CONTROLLER = readFileSync(path.join(API, 'src/runner-api/runner-api.controller.ts'), 'utf8');

function turnCompleteHandler(): string {
  const start = CONTROLLER.indexOf('async turnComplete(');
  assert.ok(start > 0);
  // Up to the next top-level method. The whole ACK transaction lives inside.
  const rest = CONTROLLER.slice(start);
  const end = rest.indexOf('\n  @Post(');
  return end > 0 ? rest.slice(0, end) : rest;
}

test('the callback compares the reported exit code against the declared one', () => {
  const handler = turnCompleteHandler();
  // The comparison is delegated, not re-implemented: one predicate, in the pure boundary, shared
  // with every other reader of a criterion. A second inline `===` here would be a fork of it.
  assert.match(handler, /deriveTaskCompletionStatus\(\{/u);
  assert.match(handler, /executableExitCode: actualExitCode/u);
  assert.match(handler, /acceptanceExpectedExitCode: expectedExitCode/u);
  assert.match(handler, /const actualExitCode = dto\.shellExitCode!/u);
  // FAILED is the conservative half and is NOT criterion-derived: `deriveTaskCompletionStatus`
  // can only ever answer DONE or null, so the fallback has to be spelled at the call site.
  assert.match(handler, /const derivedStatus = completed \?\? TaskStatus\.FAILED;/u);
});

test('the derived status is the only Task write, and it is a compare-and-set', () => {
  const handler = turnCompleteHandler();
  const statusWrites = [...handler.matchAll(/(?:tx|this\.prisma)\.task\.(update|updateMany)\(/gu)];
  assert.deepEqual(statusWrites.map((match) => match[0]), ['tx.task.updateMany('],
    'exactly one Task write: a second route to a status is a second criterion');
  // Its WHERE repeats the declaration and the pending status, so the write fails closed if it is
  // ever moved out from under the row lock taken above it.
  const write = handler.slice(handler.indexOf('tx.task.updateMany('));
  const body = write.slice(0, write.indexOf('});'));
  for (const guard of [
    /status: \{ in: \[\.\.\.EXECUTABLE_ACCEPTANCE_PENDING_STATUSES\] \}/u,
    /acceptanceCommand: currentCheck\.acceptanceCommand/u,
    /acceptanceExpectedExitCode: expectedExitCode/u,
    /completionCriterion: 'EXECUTABLE'/u,
    /data: \{ status: derivedStatus \}/u,
  ]) {
    assert.match(body, guard, `the compare-and-set lost ${guard}`);
  }
});

test('only exits and legacy reports reach comparison, and an environment end never fails the session', () => {
  const handler = turnCompleteHandler();
  // A reason this server does not know is dropped, never refused: the round is judged as a legacy one.
  assert.match(handler, /const reportedEndReason = taskAcceptanceTurn \? dto\.acceptanceEndReason : undefined/);
  assert.match(handler, /\(ACCEPTANCE_END_REASONS as readonly string\[\]\)\.includes\(reportedEndReason\) \? reportedEndReason : null/);
  assert.doesNotMatch(handler, /Unknown acceptance end reason/);
  assert.match(handler, /const environmentEnd = endReason != null && endReason !== 'exited'/);
  assert.match(handler, /if \(currentCheck && !environmentEnd && dto\.status === RunStatus\.SUCCEEDED && Number\.isInteger\(dto\.shellExitCode\)\)/);
  assert.match(handler, /if \(currentCheck && environmentEnd\) \{\s+checkRetryAt = acceptanceRetryAt/);
  assert.match(handler, /if \(!checkRetryAt\) \{\s+checkNeedsAction = true;\s+const why = await openUnavailableCheck/);
  assert.match(handler, /if \(currentCheck && !acceptanceTaskChanged && !environmentEnd\)/);
  // A result of a declaration edited while its check ran is neither compared nor a failure of the session.
  assert.match(handler, /let failSession = dto\.status === RunStatus\.FAILED && !regionStopped && !environmentEnd && !checkDiscarded;/);
  assert.match(handler, /await recordTaskAcceptanceRound\(tx, \{[^}]*endReason,[^}]*retryAt: checkRetryAt,/);
  assert.match(handler, /turnOutcomeOf\(\{\s+kind: completedTurn\?\.kind,\s+status: dto\.status,\s+environmentEnd,/);
});

test('the pure criterion boundary owns the comparison and has no default arm', () => {
  const criterion = readFileSync(
    path.join(API, 'src/tasks/task-completion-criterion.ts'), 'utf8',
  );
  const evaluator = criterion.slice(criterion.indexOf('export function evaluateTaskCompletion'));
  const body = evaluator.slice(0, evaluator.indexOf('\n}\n'));
  assert.doesNotMatch(body, /throw\b/u, 'an unsatisfied criterion is a state, not an error');
  assert.doesNotMatch(body, /default:/u);
  assert.match(body, /case 'EXECUTABLE':/u);
  assert.match(body, /case 'VERIFICATION':/u);
  assert.match(body, /case 'EVIDENCE_JUDGMENT':/u);
  // EVIDENCE_JUDGMENT was restored on 2026-09-04, separately and from its own facts. What this
  // file is answerable for is that the two did not run together: its arm reads its own two
  // revisions and neither of the exit-code facts.
  const evidenceArm = body.slice(body.indexOf("case 'EVIDENCE_JUDGMENT':"));
  assert.doesNotMatch(evidenceArm.slice(0, evidenceArm.indexOf('break;')),
    /executableExitCode|acceptanceExpectedExitCode/u,
    'the third criterion may not be settled by the exit-code comparison');
  // `deriveTaskCompletionStatus` is still the one projection onto a status.
  assert.match(criterion, /return evaluateTaskCompletion\(facts\)\.satisfied \? 'DONE' : null;/u);
});
