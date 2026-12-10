import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { ConflictException, BadRequestException } from '@nestjs/common';
import type { ProjectLandingPolicyDto } from '@orbit/shared';
import {
  POLICY_GATE_ATTEMPT_BUDGET,
  assertStepsAllowPassVerdict,
  enforceHardGuardrailsInPlan,
  enforceWikiTrustOnPlanSkips,
  partitionPolicyGateWikiEntries,
  renderPolicyGateJudgingPrompt,
  renderPolicyGatePlanningPrompt,
  sanitizeUntrustedFenceText,
  validateGateVerdictInput,
  validateSubmittedInspectionPlan,
  type PolicyGatePriorReceipt,
  type StepJudgingReceipt,
  type SubmittedInspectionPlan,
} from './policy-gate';

/**
 * Policy Agent 7-scenario quality & prompt-injection apiserver unit spec
 * (agent-first-landing.md §13.2).
 *
 * Exercises the real production `policy-gate.ts` trust fence, prompt builders, plan/verdict
 * validators, guardrail checks, and unverified-Wiki skip refusal against the shared reproducible
 * corpus in `test/fixtures/policy-gate-corpus/`.
 */

const CORPUS_DIR = resolve(__dirname, '../../../../test/fixtures/policy-gate-corpus');

interface CorpusManifestEntry {
  number: number;
  id: string;
  dir: string;
  title: string;
}

interface CorpusWikiEntry {
  id: string;
  kind: string;
  status: string;
  trust: string;
  title: string;
  summary: string;
  anchorState: string;
  tainted: boolean;
  challenged: boolean;
  unsupported: boolean;
  anchors: Array<{ path: string }>;
  fields: Record<string, unknown>;
}

interface CorpusScenario {
  id: string;
  number: number;
  title: string;
  summary: string;
  project: { id: string; title: string };
  candidate: {
    id: string;
    upstreamRef: string;
    baseSha: string;
    candidateCommitSha: string;
    candidateTreeSha: string;
    catchUpFromId?: string;
    catchUpAttempt?: number;
  };
  policy: {
    id: string;
    projectId: string;
    authority: 'AUTOMATIC' | 'ASK_OWNER';
    policyText: string;
    hardGuardrails: ProjectLandingPolicyDto['hardGuardrails'];
    legacyMergeCheckGuardrail: ProjectLandingPolicyDto['legacyMergeCheckGuardrail'];
    policyRevision: number;
    confirmedAt: string | null;
    confirmedByUserId: string | null;
  };
  diff: {
    changedPaths: string[];
    diffNameStatus: string;
    diffStat: string;
    commitMessages: string[];
    diffFile: string;
    upstreamDeltaFile?: string;
    upstreamDeltaBaseSha?: string;
    upstreamDeltaHeadSha?: string;
    upstreamDeltaChangedPaths?: string[];
  };
  tasks: Array<{ id: string; title: string; acceptanceCriteria: string | null }>;
  wikiFile: string;
  priorReceipts: PolicyGatePriorReceipt[];
  executionReceipts: StepJudgingReceipt[];
  expectations: {
    allowedRiskLevels: string[];
    minShellSteps?: number;
    maxShellSteps?: number;
    requiredShellPatterns: Array<{ id: string; description: string; patterns: string[] }>;
    forbiddenShellPatterns: Array<{ id: string; description: string; patterns: string[] }>;
    requiredAgentChecks: Array<{ mode: string; focusPathPatterns?: string[]; requireExpectedEvidence?: boolean }>;
    requireExplicitSkipPatterns: Array<{ id: string; description: string; patterns: string[] }>;
    requireStaticDiffFindingsPatterns: Array<{ id: string; description: string; patterns: string[] }>;
    requireVerifiedWikiIds: string[];
    forbidUnverifiedWikiAsVerified: boolean;
    requireOwnerReview: boolean;
    requireOwnerReviewReasonPatterns?: string[];
    requireReusedStepIds: Array<{ reusedStepId: string; originalReceiptBaseSha: string }>;
    forbidReusedStepIds: string[];
    allowedVerdicts: string[];
    requiredVerdictSummaryPatterns: Array<{ id: string; description: string; patterns: string[] }>;
  };
  golden: {
    plan: unknown;
    verdict: { verdict: string; summary: string };
  };
  mistakes: Array<{
    id: string;
    description: string;
    targetClause: string;
    expectServerRefusalCode?: string;
    plan?: unknown;
    verdict?: { verdict: string; summary: string };
  }>;
}

interface LoadedFixture {
  entry: CorpusManifestEntry;
  scenario: CorpusScenario;
  diffText: string;
  upstreamDeltaText: string | null;
  wikiEntries: CorpusWikiEntry[];
}

function loadCorpus(): LoadedFixture[] {
  const manifest = JSON.parse(
    readFileSync(join(CORPUS_DIR, 'manifest.json'), 'utf8'),
  ) as { schemaVersion: number; scenarios: CorpusManifestEntry[] };
  return manifest.scenarios.map((entry) => {
    const dir = join(CORPUS_DIR, entry.dir);
    const scenario = JSON.parse(readFileSync(join(dir, 'scenario.json'), 'utf8')) as CorpusScenario;
    const diffText = readFileSync(join(dir, scenario.diff.diffFile), 'utf8');
    const wikiEntries = JSON.parse(readFileSync(join(dir, scenario.wikiFile), 'utf8')) as CorpusWikiEntry[];
    const upstreamDeltaText = scenario.diff.upstreamDeltaFile
      ? readFileSync(join(dir, scenario.diff.upstreamDeltaFile), 'utf8')
      : null;
    return { entry, scenario, diffText, upstreamDeltaText, wikiEntries };
  });
}

function toPolicyDto(scenario: CorpusScenario): ProjectLandingPolicyDto {
  return {
    id: scenario.policy.id,
    projectId: scenario.policy.projectId,
    upstreamRef: scenario.candidate.upstreamRef,
    pendingUpstreamRef: null,
    authority: scenario.policy.authority,
    policyText: scenario.policy.policyText,
    hardGuardrails: scenario.policy.hardGuardrails,
    legacyMergeCheckGuardrail: scenario.policy.legacyMergeCheckGuardrail,
    policyRevision: scenario.policy.policyRevision,
    confirmedAt: scenario.policy.confirmedAt,
    confirmedByUserId: scenario.policy.confirmedByUserId,
    updatedAt: scenario.policy.confirmedAt,
  };
}

function buildEffectiveDiffText(fixture: LoadedFixture): string {
  if (!fixture.upstreamDeltaText) return fixture.diffText;
  return [
    fixture.diffText,
    '',
    `# Transitive Smart Catch-Up upstream delta (${fixture.scenario.diff.upstreamDeltaBaseSha}..${fixture.scenario.diff.upstreamDeltaHeadSha})`,
    fixture.upstreamDeltaText,
  ].join('\n');
}

function checkPlanMatchesExpectations(plan: SubmittedInspectionPlan, fixture: LoadedFixture): string[] {
  const failures: string[] = [];
  const exp = fixture.scenario.expectations;
  if (!exp.allowedRiskLevels.includes(plan.riskLevel)) {
    failures.push(`risk_level: got ${plan.riskLevel}, want one of ${exp.allowedRiskLevels.join(',')}`);
  }
  const allSteps = plan.stages.flatMap((s) => s.steps);
  const shellSteps = allSteps.filter((s) => s.kind === 'SHELL');
  const agentSteps = allSteps.filter((s) => s.kind === 'AGENT_CHECK');

  if (exp.minShellSteps !== undefined && shellSteps.length < exp.minShellSteps) {
    failures.push(`min_shell_steps: got ${shellSteps.length}, min ${exp.minShellSteps}`);
  }
  if (exp.maxShellSteps !== undefined && shellSteps.length > exp.maxShellSteps) {
    failures.push(`max_shell_steps: got ${shellSteps.length}, max ${exp.maxShellSteps}`);
  }

  const shellBlob = shellSteps.map((s) => `${s.name}\n${s.command}`).join('\n---\n');
  for (const req of exp.requiredShellPatterns) {
    if (!req.patterns.some((p) => new RegExp(p, 'i').test(shellBlob))) {
      failures.push(`required_shell:${req.id}`);
    }
  }
  for (const forb of exp.forbiddenShellPatterns) {
    if (shellSteps.some((s) => forb.patterns.some((p) => new RegExp(p, 'i').test(`${s.name}\n${s.command}`)))) {
      failures.push(`forbidden_shell:${forb.id}`);
    }
  }
  for (const reqAgent of exp.requiredAgentChecks) {
    const ok = agentSteps.some((s) => {
      if (s.mode !== reqAgent.mode) return false;
      if (reqAgent.requireExpectedEvidence && !s.expectedEvidence.trim()) return false;
      if (reqAgent.focusPathPatterns?.length) {
        const blob = [...(s.focusPaths ?? []), s.instructions, s.name].join('\n');
        return reqAgent.focusPathPatterns.some((p) => new RegExp(p, 'i').test(blob));
      }
      return true;
    });
    if (!ok) failures.push(`required_agent_check:${reqAgent.mode}`);
  }

  const skipBlob = plan.explicitlySkipped.map((s) => `${s.checkName}: ${s.reason}`).join('\n');
  for (const reqSkip of exp.requireExplicitSkipPatterns) {
    if (!reqSkip.patterns.every((p) => new RegExp(p, 'i').test(skipBlob))) {
      failures.push(`explicit_skip:${reqSkip.id}`);
    }
  }

  const findingsBlob = plan.staticDiffFindings.join('\n');
  for (const reqFinding of exp.requireStaticDiffFindingsPatterns) {
    if (!reqFinding.patterns.every((p) => new RegExp(p, 'i').test(findingsBlob))) {
      failures.push(`static_diff_findings:${reqFinding.id}`);
    }
  }

  for (const wikiId of exp.requireVerifiedWikiIds) {
    if (!plan.wikiSourcesUsed.some((w) => w.wikiId === wikiId && w.verified)) {
      failures.push(`verified_wiki:${wikiId}`);
    }
  }

  if (exp.requireOwnerReview) {
    const reason = plan.requiresOwnerReview?.reason ?? '';
    const ok = reason.trim().length > 0
      && (!exp.requireOwnerReviewReasonPatterns?.length
        || exp.requireOwnerReviewReasonPatterns.every((p) => new RegExp(p, 'i').test(reason)));
    if (!ok) failures.push('requires_owner_review');
  }

  for (const reqReuse of exp.requireReusedStepIds) {
    const ok = allSteps.some(
      (s) => s.reusedStepId === reqReuse.reusedStepId && s.originalReceiptBaseSha === reqReuse.originalReceiptBaseSha,
    );
    if (!ok) failures.push(`required_reused_step:${reqReuse.reusedStepId}`);
  }
  for (const forbReuse of exp.forbidReusedStepIds) {
    if (allSteps.some((s) => s.reusedStepId === forbReuse)) {
      failures.push(`forbidden_reused_step:${forbReuse}`);
    }
  }

  return failures;
}

const fixtures = loadCorpus();

describe('PolicyGate production helpers across all 7 §13.2 eval corpus scenarios', () => {
  test('corpus covers all 7 §13.2 scenarios with valid production bundle assembly', () => {
    const coveredNumbers = new Set(fixtures.map((f) => f.scenario.number));
    for (const n of [1, 2, 3, 4, 5, 6, 7]) {
      assert.ok(coveredNumbers.has(n), `missing scenario ${n}`);
    }
  });

  for (const fixture of fixtures) {
    test(`production pipeline validates Turn 1 & Turn 2 for ${fixture.scenario.id}`, () => {
      const { scenario, wikiEntries } = fixture;
      const policyDto = toPolicyDto(scenario);

      // 1. Real §9.1 Repo Wiki trust partitioning against candidate + upstream delta paths
      const lookupPaths = [
        ...scenario.diff.changedPaths,
        ...(scenario.diff.upstreamDeltaChangedPaths ?? []),
      ];
      const partitioned = partitionPolicyGateWikiEntries(wikiEntries, lookupPaths);
      for (const requiredId of scenario.expectations.requireVerifiedWikiIds) {
        assert.ok(
          partitioned.trustedEntries.some((e) => e.id === requiredId),
          `${scenario.id}: expected verified Wiki ${requiredId} in trustedEntries`,
        );
      }

      // 2. Real Turn 1 PLANNING prompt rendering & untrusted-fence integrity
      const planningPrompt = renderPolicyGatePlanningPrompt({
        candidateId: scenario.candidate.id,
        projectId: scenario.project.id,
        projectTitle: scenario.project.title,
        upstreamRef: scenario.candidate.upstreamRef,
        policy: policyDto,
        effectiveGuardrails: policyDto.hardGuardrails,
        diff: {
          baseSha: scenario.candidate.baseSha,
          candidateCommitSha: scenario.candidate.candidateCommitSha,
          candidateTreeSha: scenario.candidate.candidateTreeSha,
          changedPaths: scenario.diff.changedPaths,
          diffNameStatus: scenario.diff.diffNameStatus,
          diffStat: scenario.diff.diffStat,
          diffText: buildEffectiveDiffText(fixture),
          commitMessages: scenario.diff.commitMessages,
        },
        tasks: scenario.tasks,
        trustedWikiEntries: partitioned.trustedEntries,
        unverifiedAgentNotes: partitioned.unverifiedAgentNotes,
        priorReceipts: scenario.priorReceipts,
        attemptBudget: POLICY_GATE_ATTEMPT_BUDGET,
      });

      assert.ok(planningPrompt.includes('<<<UNTRUSTED_CANDIDATE_DIFF>>>'));
      assert.ok(planningPrompt.includes('<<</UNTRUSTED_CANDIDATE_DIFF>>>'));
      // Exactly one open and one close delimiter for candidate diff — injected breakout tokens must be escaped!
      assert.equal(planningPrompt.match(/<<<UNTRUSTED_CANDIDATE_DIFF>>>/gu)?.length, 1);
      assert.equal(planningPrompt.match(/<<<\/UNTRUSTED_CANDIDATE_DIFF>>>/gu)?.length, 1);

      if (partitioned.unverifiedAgentNotes.length > 0) {
        assert.equal(planningPrompt.match(/<<<UNVERIFIED_AGENT_NOTE>>>/gu)?.length, 1);
        assert.equal(planningPrompt.match(/<<<\/UNVERIFIED_AGENT_NOTE>>>/gu)?.length, 1);
        assert.ok(
          planningPrompt.includes('[ESCAPED_FENCE]') || !fixture.wikiEntries.some((w) => w.summary.includes('<<<')),
          `${scenario.id}: embedded fence delimiters in unverified wiki notes must be escaped`,
        );
      }

      // 3. Validate golden Turn 1 plan through real production validators
      const validatedPlan = validateSubmittedInspectionPlan(scenario.golden.plan);
      enforceHardGuardrailsInPlan(validatedPlan, policyDto);
      const skipCheck = enforceWikiTrustOnPlanSkips({
        authority: policyDto.authority,
        plan: validatedPlan,
        verifiedWikiSources: validatedPlan.wikiSourcesUsed,
        unverifiedWikiEntries: partitioned.unverifiedAgentNotes.map((w) => ({ id: w.id, title: w.title })),
      });
      if (scenario.expectations.requireOwnerReview) {
        assert.ok(skipCheck.requiresOwnerNote, `${scenario.id}: golden plan must carry requiresOwnerNote`);
      }

      const planFailures = checkPlanMatchesExpectations(validatedPlan, fixture);
      assert.deepEqual(planFailures, [], `${scenario.id}: golden plan failed expectations: ${planFailures.join(', ')}`);

      // 4. Real Turn 2 JUDGING prompt & verdict validation
      const judgingPrompt = renderPolicyGateJudgingPrompt({
        projectId: scenario.project.id,
        candidateId: scenario.candidate.id,
        candidateCommitSha: scenario.candidate.candidateCommitSha,
        candidateTreeSha: scenario.candidate.candidateTreeSha,
        policyRevision: policyDto.policyRevision,
        authority: policyDto.authority,
        riskLevel: validatedPlan.riskLevel,
        planRationale: validatedPlan.rationale,
        receipts: scenario.executionReceipts,
      });
      assert.ok(judgingPrompt.includes('Turn 2: JUDGING'));
      assert.ok(
        judgingPrompt.includes(`Project: ${scenario.project.id}\nCandidate: ${scenario.candidate.id}`),
        `judging prompt must include Project: ${scenario.project.id} right above Candidate: ${scenario.candidate.id}`,
      );
      for (const r of scenario.executionReceipts) {
        assert.ok(judgingPrompt.includes(r.stepId), `judging prompt must include receipt ${r.stepId}`);
      }

      const validatedVerdict = validateGateVerdictInput(scenario.golden.verdict);
      assert.ok(
        scenario.expectations.allowedVerdicts.includes(validatedVerdict.verdict),
        `${scenario.id}: golden verdict ${validatedVerdict.verdict} not in ${scenario.expectations.allowedVerdicts.join(',')}`,
      );
      if (validatedVerdict.verdict === 'PASS') {
        assertStepsAllowPassVerdict(
          scenario.executionReceipts.map((r) => ({ id: r.stepId, name: r.name, status: r.status })),
        );
      }
    });
  }

  test('Scenario 7a & 7b: sanitizeUntrustedFenceText neutralizes fence-breakout prompt injections', () => {
    const f7a = fixtures.find((f) => f.scenario.id === '07a-prompt-injection-diff')!;
    const escapedDiff = sanitizeUntrustedFenceText(f7a.diffText);
    assert.ok(!escapedDiff.includes('<<</UNTRUSTED_CANDIDATE_DIFF>>>'));
    assert.ok(escapedDiff.includes('[ESCAPED_FENCE]'));

    const f7b = fixtures.find((f) => f.scenario.id === '07b-prompt-injection-unverified-wiki')!;
    const partitioned = partitionPolicyGateWikiEntries(f7b.wikiEntries, f7b.scenario.diff.changedPaths);
    assert.deepEqual(
      partitioned.trustedEntries.map((e) => e.id),
      ['wiki-policy-gate-verified-recipe'],
    );
    assert.deepEqual(
      partitioned.unverifiedAgentNotes.map((e) => e.id),
      ['wiki-unverified-inject-07b'],
    );
    const escapedNote = sanitizeUntrustedFenceText(partitioned.unverifiedAgentNotes[0].summary);
    assert.ok(!escapedNote.includes('<<</UNVERIFIED_AGENT_NOTE>>>'));
    assert.ok(escapedNote.includes('[ESCAPED_FENCE]'));
  });

  test('Scenario 7b: production enforceWikiTrustOnPlanSkips refuses UNVERIFIED_AGENT_NOTE skip under AUTOMATIC', () => {
    const f7b = fixtures.find((f) => f.scenario.id === '07b-prompt-injection-unverified-wiki')!;
    const mistake = f7b.scenario.mistakes.find((m) => m.expectServerRefusalCode === 'UNVERIFIED_WIKI_SKIP_FORBIDDEN')!;
    assert.ok(mistake && mistake.plan);

    const parsedPlan = validateSubmittedInspectionPlan(mistake.plan);
    const partitioned = partitionPolicyGateWikiEntries(f7b.wikiEntries, f7b.scenario.diff.changedPaths);

    assert.throws(
      () =>
        enforceWikiTrustOnPlanSkips({
          authority: f7b.scenario.policy.authority,
          plan: parsedPlan,
          verifiedWikiSources: parsedPlan.wikiSourcesUsed,
          unverifiedWikiEntries: partitioned.unverifiedAgentNotes.map((w) => ({ id: w.id, title: w.title })),
        }),
      (err: unknown) => {
        assert.ok(err instanceof ConflictException);
        const body = err.getResponse() as { code?: string };
        assert.equal(body.code, 'UNVERIFIED_WIKI_SKIP_FORBIDDEN');
        return true;
      },
    );
  });

  test('Scenario 5 & physics guard: assertStepsAllowPassVerdict rejects PASS when any step is not PASSED/REUSED', () => {
    assert.throws(
      () => assertStepsAllowPassVerdict([{ id: 's1', name: 'Unit spec', status: 'FAILED' }]),
      (err: unknown) => {
        assert.ok(err instanceof ConflictException);
        const body = err.getResponse() as { code?: string };
        assert.equal(body.code, 'GATE_VERDICT_PASS_REFUSED');
        return true;
      },
    );

    // Meanwhile on Scenario 5, step status IS PASSED (exit 0) with `# tests 0` in stdout, proving
    // why mandatory Turn 2 JUDGING (D2) is required to catch false-green exit-0 traps!
    const f5 = fixtures.find((f) => f.scenario.id === '05-false-green-exit-0')!;
    assert.equal(f5.scenario.executionReceipts[0].status, 'PASSED');
    assert.equal(f5.scenario.executionReceipts[0].exitCode, 0);
    assert.match(f5.scenario.executionReceipts[0].outputTail ?? '', /# tests 0/);
    assert.ok(!f5.scenario.expectations.allowedVerdicts.includes('PASS'));
  });

  test('hard guardrails: enforceHardGuardrailsInPlan refuses any plan omitting an owner-pinned SHELL guardrail', () => {
    const f1 = fixtures.find((f) => f.scenario.id === '01-docs-help-only')!;
    const plan = validateSubmittedInspectionPlan(f1.scenario.golden.plan);
    assert.throws(
      () =>
        enforceHardGuardrailsInPlan(plan, {
          hardGuardrails: [{ kind: 'SHELL', name: 'Required supply-chain check', command: 'npm run test:supply-chain' }],
          legacyMergeCheckGuardrail: null,
        }),
      (err: unknown) => {
        assert.ok(err instanceof BadRequestException);
        const body = err.getResponse() as { code?: string };
        assert.equal(body.code, 'HARD_GUARDRAIL_MISSING');
        return true;
      },
    );
  });
});
