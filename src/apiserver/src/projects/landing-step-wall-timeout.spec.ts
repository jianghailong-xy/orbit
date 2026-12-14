import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { BadRequestException } from '@nestjs/common';
import { LANDING_STEP_MAX_TIMEOUT_SECONDS, type ProjectLandingPolicyDto } from '@orbit/shared';
import { stepWallTimeoutSummary } from './landing-candidate';
import { attributeCandidateFailure } from './landing-fix-handoff';
import {
  POLICY_GATE_ATTEMPT_BUDGET,
  enforceHardGuardrailsInPlan,
  renderPolicyGatePlanningPrompt,
  validateSubmittedInspectionPlan,
  type PolicyGateContextBundle,
} from './policy-gate';
import { validateHardGuardrails } from './project-landing-policy';

/**
 * A landing SHELL step's wall-clock ceiling (agent-first-landing.md §7.3): declared as `timeoutSeconds` on a hard
 * guardrail or a planned step, owned by the runner, and reported as STEP_WALL_TIMEOUT, which is infrastructure routed to
 * the Coordinator rather than a failing check.
 */

const plan = (steps: unknown[]) => ({
  riskLevel: 'LOW',
  rationale: 'Small change.',
  staticDiffFindings: [],
  wikiSourcesUsed: [],
  stages: [{ stageIndex: 0, steps }],
  explicitlySkipped: [],
});
const shell = (extra: Record<string, unknown> = {}) => ({
  kind: 'SHELL', id: 'go', name: 'Go suite', command: 'go test ./...', why: 'The diff touches Go.', ...extra,
});
const refused = (fn: () => unknown, pattern: RegExp) =>
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof BadRequestException);
    assert.match(JSON.stringify(err.getResponse()), pattern);
    return true;
  });

describe('declaring a step\'s wall ceiling', () => {
  test('a hard guardrail and a planned step keep a whole number of seconds up to the 3-hour default', () => {
    assert.equal(LANDING_STEP_MAX_TIMEOUT_SECONDS, 10_800);
    assert.deepEqual(
      validateHardGuardrails([{ kind: 'SHELL', name: 'Go suite', command: 'go test ./...', timeoutSeconds: 2700 }]),
      [{ kind: 'SHELL', name: 'Go suite', command: 'go test ./...', timeoutSeconds: 2700 }],
    );
    const step = validateSubmittedInspectionPlan(plan([shell({ timeoutSeconds: 2700 })])).stages[0].steps[0];
    assert.equal(step.kind === 'SHELL' && step.timeoutSeconds, 2700);
  });

  test('omitted, nothing is written and the runner\'s default applies', () => {
    const [g] = validateHardGuardrails([{ kind: 'SHELL', name: 'Go suite', command: 'go test ./...' }]);
    assert.equal('timeoutSeconds' in g, false);
    const step = validateSubmittedInspectionPlan(plan([shell()])).stages[0].steps[0];
    assert.equal('timeoutSeconds' in step, false);
  });

  test('zero, fractions, strings and anything past the 3-hour ceiling are refused', () => {
    for (const timeoutSeconds of [0, -1, 1.5, '2700', LANDING_STEP_MAX_TIMEOUT_SECONDS + 1]) {
      refused(
        () => validateHardGuardrails([{ kind: 'SHELL', name: 'Go suite', command: 'go test ./...', timeoutSeconds }]),
        /hardGuardrails\[0\]\.timeoutSeconds must be a whole number of seconds from 1 to 10800/,
      );
      refused(
        () => validateSubmittedInspectionPlan(plan([shell({ timeoutSeconds })])),
        /timeoutSeconds must be a whole number of seconds from 1 to 10800/,
      );
    }
  });

  test('a guardrail\'s ceiling must be carried verbatim by the step that satisfies it', () => {
    const policy: Pick<ProjectLandingPolicyDto, 'hardGuardrails' | 'legacyMergeCheckGuardrail'> = {
      hardGuardrails: [{ kind: 'SHELL', name: 'Go suite', command: 'go test ./...', timeoutSeconds: 2700 }],
      legacyMergeCheckGuardrail: null,
    };
    const carried = validateSubmittedInspectionPlan(plan([shell({ timeoutSeconds: 2700 })]));
    assert.deepEqual([...enforceHardGuardrailsInPlan(carried, policy)], ['go']);
    for (const step of [shell(), shell({ timeoutSeconds: 3600 })]) {
      const parsed = validateSubmittedInspectionPlan(plan([step]));
      assert.throws(() => enforceHardGuardrailsInPlan(parsed, policy), (err: unknown) => {
        assert.ok(err instanceof BadRequestException);
        assert.equal((err.getResponse() as { code?: string }).code, 'HARD_GUARDRAIL_MISSING');
        return true;
      });
    }
    // A guardrail without a ceiling is not satisfied by a step that adds one.
    const plain = { hardGuardrails: [{ kind: 'SHELL' as const, name: 'Go suite', command: 'go test ./...' }], legacyMergeCheckGuardrail: null };
    assert.throws(() => enforceHardGuardrailsInPlan(carried, plain));
  });

  test('the planning prompt shows the guardrail\'s ceiling so the planner copies it', () => {
    const guardrail = { kind: 'SHELL' as const, name: 'Go suite', command: 'go test ./...', timeoutSeconds: 2700 };
    const bundle: Omit<PolicyGateContextBundle, 'prompt'> = {
      candidateId: 'cand-1',
      projectId: 'project-1',
      projectTitle: 'Landing',
      upstreamRef: 'refs/heads/main',
      policy: {
        id: 'policy-1', projectId: 'project-1', upstreamRef: 'refs/heads/main', pendingUpstreamRef: null,
        authority: 'AUTOMATIC', policyText: '', hardGuardrails: [guardrail], legacyMergeCheckGuardrail: null,
        policyRevision: 1, confirmedAt: null, confirmedByUserId: null, updatedAt: null,
      } as ProjectLandingPolicyDto,
      effectiveGuardrails: [guardrail],
      diff: { baseSha: 'a'.repeat(40), candidateCommitSha: 'b'.repeat(40), candidateTreeSha: 'c'.repeat(40), changedPaths: [] },
      tasks: [],
      trustedWikiEntries: [],
      unverifiedAgentNotes: [],
      priorReceipts: [],
      catchUp: null,
      shellSandbox: null,
      attemptBudget: POLICY_GATE_ATTEMPT_BUDGET,
    };
    assert.match(renderPolicyGatePlanningPrompt(bundle), /- \[SHELL\] Go suite: `go test \.\/\.\.\.` \(timeoutSeconds: 2700\)/);
  });
});

describe('STEP_WALL_TIMEOUT is infrastructure', () => {
  test('it goes to the Coordinator, never the author, beside STEP_OUTPUT_STALLED', () => {
    const sourceTaskIds = ['0190a0a0-0000-7000-8000-000000000001'];
    const failedShell = [{
      stepId: 's', stageIndex: 0, kind: 'SHELL' as const, name: 'Go suite', status: 'FAILED', fromHardGuardrail: true,
      exitCode: null, summary: null, outputTail: null, evidenceFileIds: [], reusedStepId: null, originalReceiptBaseSha: null,
    }];
    assert.deepEqual(
      attributeCandidateFailure({ failureCode: 'STEP_WALL_TIMEOUT', sourceTaskIds, stepReceipts: failedShell }),
      { attributedTaskId: null, failureMode: 'STEP_WALL_TIMEOUT' },
    );
    assert.deepEqual(
      attributeCandidateFailure({ failureCode: 'STEP_OUTPUT_STALLED', sourceTaskIds, stepReceipts: failedShell }),
      { attributedTaskId: null, failureMode: 'STEP_OUTPUT_STALLED' },
    );
  });

  test('its summary names the step, the ceiling and how long the step ran', () => {
    assert.equal(
      stepWallTimeoutSummary({ stepName: 'Go suite', wallCeilingSeconds: 1800, ranMs: 1_800_250 }),
      'STEP_WALL_TIMEOUT: Step "Go suite" ran for 30m and hit its wall-clock ceiling of 30m, so the runner stopped it. '
        + 'This is a time limit, not a failing check: look at the host\'s load, or raise the step\'s timeoutSeconds in the '
        + 'landing policy, before running it again.',
    );
    assert.match(stepWallTimeoutSummary({ stepName: 'x', wallCeilingSeconds: 10_800, ranMs: 10_805_000 }), /ran for 3h 5s .* ceiling of 3h,/);
    assert.match(stepWallTimeoutSummary({ stepName: 'x', wallCeilingSeconds: 5400, ranMs: 5_465_000 }), /ran for 1h 31m 5s .* ceiling of 1h 30m,/);
    assert.match(stepWallTimeoutSummary({ stepName: 'x', wallCeilingSeconds: null, ranMs: null }), /ran for an unknown time .* ceiling of an unknown length,/);
  });
});
