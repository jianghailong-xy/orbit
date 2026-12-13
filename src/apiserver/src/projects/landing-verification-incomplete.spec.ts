/**
 * VERIFICATION_INCOMPLETE without a database (docs/landing-agent-first-design.md §3.3, §10):
 * a NEEDS_OWNER that names no reason reads as OWNER_JUDGMENT; the landing-fix attribution blames a red
 * check, never the reviewer's question, and hands a candidate with no red check to the coordinator;
 * the author's message names the checks that never ran.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  attributeCandidateFailure,
  candidateLandingFixMessage,
  type CandidateFailureOpenItemPayload,
  type FrozenCandidateStepReceipt,
} from './landing-fix-handoff';
import { validateGateVerdictInput } from './policy-gate';

const TASK_A = '0190a5f2-0000-7000-8000-00000000000a';
const TASK_B = '0190a5f2-0000-7000-8000-00000000000b';

function step(name: string, status: string, kind: 'SHELL' | 'AGENT_CHECK' = 'SHELL'): FrozenCandidateStepReceipt {
  return {
    stepId: name, stageIndex: 0, kind, name, status, fromHardGuardrail: false,
    exitCode: status === 'FAILED' ? 1 : null, summary: `${name}: ${status}`, outputTail: null,
    evidenceFileIds: [], reusedStepId: null, originalReceiptBaseSha: null,
  };
}

test('a NEEDS_OWNER with no reason reads as OWNER_JUDGMENT, and says it was defaulted', () => {
  assert.deepEqual(validateGateVerdictInput({ verdict: 'NEEDS_OWNER', summary: 's' }),
    { verdict: 'NEEDS_OWNER', summary: 's', needsOwnerReason: 'OWNER_JUDGMENT', reasonDefaulted: true });
  assert.deepEqual(validateGateVerdictInput({ verdict: 'NEEDS_OWNER', summary: 's', needsOwnerReason: 'PROMPT_INJECTION' }),
    { verdict: 'NEEDS_OWNER', summary: 's', needsOwnerReason: 'PROMPT_INJECTION' });
  assert.deepEqual(validateGateVerdictInput({ verdict: 'PASS', summary: 's' }), { verdict: 'PASS', summary: 's' });
});

test('VERIFICATION_INCOMPLETE is attributed by its red checks; with none, the coordinator gets it', () => {
  const red = [step('gofmt', 'FAILED'), step('runner-go tests', 'SKIPPED_UPSTREAM_FAIL')];
  assert.deepEqual(
    attributeCandidateFailure({ failureCode: 'VERIFICATION_INCOMPLETE', sourceTaskIds: [TASK_A], stepReceipts: red }),
    { attributedTaskId: TASK_A, failureMode: 'SHELL' },
    'one task, a red shell check: the author fixes it',
  );
  assert.deepEqual(
    attributeCandidateFailure({ failureCode: 'VERIFICATION_INCOMPLETE', sourceTaskIds: [TASK_A, TASK_B], stepReceipts: red }),
    { attributedTaskId: null, failureMode: 'SHELL' },
    'a batch with no named task: the coordinator',
  );
  // The reviewer's own NEEDS_OWNER step is a question, not a red: it blames nobody.
  const questionOnly = [step('stage-4-evidence', 'NEEDS_OWNER', 'AGENT_CHECK'), step('runner-go tests', 'CANCELLED')];
  assert.deepEqual(
    attributeCandidateFailure({ failureCode: 'VERIFICATION_INCOMPLETE', sourceTaskIds: [TASK_A], stepReceipts: questionOnly }),
    { attributedTaskId: null, failureMode: 'ERROR' },
  );
  // Other failure codes keep counting a NEEDS_OWNER step, as before.
  assert.deepEqual(
    attributeCandidateFailure({ failureCode: 'VERDICT_FAIL', sourceTaskIds: [TASK_A], stepReceipts: questionOnly }),
    { attributedTaskId: TASK_A, failureMode: 'AGENT_CHECK' },
  );
});

test('the author\'s landing-fix message says why the owner was not asked and names the checks that never ran', () => {
  const payload: CandidateFailureOpenItemPayload = {
    candidateId: '0190a5f2-0000-7000-8000-0000000000c1',
    landingId: '0190a5f2-0000-7000-8000-0000000000d1',
    landingSessionId: null,
    failureCode: 'VERIFICATION_INCOMPLETE',
    failureMode: 'SHELL',
    detail: 'The Policy Gate signed NEEDS_OWNER while 2 check(s) had not finished.',
    upstreamRef: 'refs/heads/main',
    baseSha: null,
    candidateCommitSha: null,
    candidateTreeSha: null,
    catchUpAttempt: 0,
    sourceTaskIds: [TASK_A],
    conflicts: [],
    stepReceipts: [step('gofmt', 'FAILED'), step('runner-go tests', 'SKIPPED_UPSTREAM_FAIL'), step('docs', 'PASSED')],
    evidenceFiles: [],
    taskTitle: 'Antigravity Auto mode',
  };
  const text = candidateLandingFixMessage({ payload, authorSessionId: TASK_B, clientTurnId: 'landing-fix:v1:x' });
  assert.ok(text.includes('The Policy Gate signed NEEDS_OWNER while 2 check(s) had not finished.'));
  assert.ok(text.includes('- gofmt (FAILED, exit 1)'));
  assert.ok(text.includes('1 check(s) never ran because an earlier one failed; they run on the fixed landing:\n- runner-go tests (SKIPPED_UPSTREAM_FAIL)'));
  assert.ok(!text.includes('Policy Gate verdict failed'));
  assert.ok(!text.includes('- docs'));
});
