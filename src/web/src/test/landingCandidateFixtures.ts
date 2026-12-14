import type {
  ProjectLandingCandidateDto,
  ProjectLandingPlanStepDto,
  ProjectOpenItemRow,
} from '@orbit/shared';

/**
 * A landing candidate shaped like the Wikova native SwiftUI landing of 2026-12-12 (board
 * `docs/mocks/landing-card-needs-owner`): six passed shell checks, one agent check the policy could
 * not let pass (NEEDS_OWNER), and the promotion check skipped behind it.
 */
export const WIKOVA_NOW = Date.parse('2026-12-12T02:30:00.000Z');
export const WIKOVA_CANDIDATE_ID = '35WikovaCand00000001';
export const WIKOVA_TREE = '01e76c4f9a2b3c4d5e6f708192a3b4c5d6e7f809';

function step(
  id: string,
  kind: 'SHELL' | 'AGENT_CHECK',
  name: string,
  status: ProjectLandingPlanStepDto['status'],
  seconds: number,
  extra: { command?: string; instructions?: string; summary?: string | null; verifierSessionId?: string | null } = {},
): ProjectLandingPlanStepDto {
  const start = Date.parse('2026-12-12T02:00:00.000Z');
  return {
    id,
    planId: 'plan-wikova',
    candidateId: WIKOVA_CANDIDATE_ID,
    stageIndex: kind === 'SHELL' ? 0 : 1,
    kind,
    name,
    why: 'w',
    spec: kind === 'SHELL'
      ? { kind: 'SHELL', id, name, command: extra.command ?? 'true', why: 'w' }
      : { kind: 'AGENT_CHECK', id, name, instructions: extra.instructions ?? 'Check it.', why: 'w' },
    fromHardGuardrail: false,
    status,
    integrationJobId: `job-${id}`,
    verifierSessionId: extra.verifierSessionId ?? null,
    verifierRetryCount: 0,
    reusedStepId: null,
    originalReceiptBaseSha: null,
    exitCode: kind === 'SHELL' && status === 'PASSED' ? 0 : null,
    summary: extra.summary ?? null,
    evidenceFileIds: [],
    outputMovedAt: null,
    quiet: false,
    quietSeconds: null,
    startedAt: status === 'PENDING' || status === 'SKIPPED_UPSTREAM_FAIL' ? null : new Date(start).toISOString(),
    finishedAt: status === 'PENDING' || status === 'SKIPPED_UPSTREAM_FAIL' ? null : new Date(start + seconds * 1000).toISOString(),
  } as ProjectLandingPlanStepDto;
}

export const WIKOVA_SHELL_STEPS: ProjectLandingPlanStepDto[] = [
  step('s1', 'SHELL', 'Verify candidate scope and existing jobs', 'PASSED', 4, { command: 'git diff --check 344f75a HEAD' }),
  step('s2', 'SHELL', 'Check project and simulator inputs', 'PASSED', 4, { command: 'xcrun simctl list devices available' }),
  step('s3', 'SHELL', 'Inspect unsigned Release product', 'PASSED', 12, { command: 'ios/verify-simulator.sh build' }),
  step('s4', 'SHELL', 'Build native iOS simulator app', 'PASSED', 13, { command: 'xcodebuild -scheme Wikova build' }),
  step('s5', 'SHELL', 'Run native unit and UI tests on iPhone', 'PASSED', 95, { command: 'ios/verify-simulator.sh iPhone' }),
  step('s6', 'SHELL', 'Run native unit and UI tests on iPad', 'PASSED', 119, { command: 'ios/verify-simulator.sh iPad' }),
];

export function wikovaAgentStep(
  status: ProjectLandingPlanStepDto['status'] = 'NEEDS_OWNER',
  summary = "Local checks passed. Can't pass under this policy: it needs uploaded IDs, uploads are forbidden.",
): ProjectLandingPlanStepDto {
  return step('a7', 'AGENT_CHECK', 'Verify native dependencies and affected scenarios', status, 1013, {
    summary,
    verifierSessionId: '35WikovaVerifier0007',
  });
}

export const WIKOVA_PROMOTION_STEP = step('a8', 'AGENT_CHECK', 'Require all six project criteria before promotion', 'SKIPPED_UPSTREAM_FAIL', 0, {
  instructions: 'Require all six project criteria before promotion.',
});

export function wikovaCandidate(
  over: Partial<ProjectLandingCandidateDto> = {},
  steps: ProjectLandingPlanStepDto[] = [...WIKOVA_SHELL_STEPS, wikovaAgentStep(), WIKOVA_PROMOTION_STEP],
): ProjectLandingCandidateDto {
  return {
    id: WIKOVA_CANDIDATE_ID,
    projectId: 'P',
    codebaseId: 'CB',
    landingId: 'L',
    landingSessionId: '35WikovaLanding00001',
    serialKey: 'main',
    policyRevision: 4,
    upstreamRef: 'refs/heads/main',
    sourceTaskIds: ['t1'],
    sourceCommits: [{ sha: 'c7355401aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }],
    baseSha: '344f75a0bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    candidateCommitSha: 'c7355401aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    candidateTreeSha: WIKOVA_TREE,
    candidateRef: 'refs/orbit/candidates/wikova',
    state: 'AWAITING_OWNER',
    failureCode: null,
    catchUpFromId: null,
    catchUpAttempt: 0,
    policySessionId: '35WikovaPolicy000001',
    policyRetryCount: 0,
    gateVerdict: 'NEEDS_OWNER',
    gateSummary: "Check 7 needs uploaded screenshots to pass, but this project's landing policy forbids uploads. Every test passed locally.",
    reviewHolder: 'COORDINATOR',
    needsOwnerReason: 'OWNER_JUDGMENT',
    declineReason: null,
    declineReasonKind: null,
    replacedByCandidateId: null,
    pullRequestId: null,
    pullRequest: null,
    landedSha: null,
    quiet: false,
    quietSeconds: null,
    createdAt: '2026-12-12T01:50:00.000Z',
    settledAt: null,
    plan: {
      id: 'plan-wikova',
      candidateId: WIKOVA_CANDIDATE_ID,
      candidateCommitSha: 'c7355401aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      candidateTreeSha: WIKOVA_TREE,
      riskLevel: 'LOW',
      rationale: '26 additions, iOS only. No SQL, schema, migrations or shared code changes.',
      staticDiffFindings: [],
      wikiSourcesUsed: [],
      explicitlySkipped: [],
      requiresOwnerNote: null,
      createdAt: '2026-12-12T01:52:00.000Z',
      steps,
    },
    ...over,
  } as ProjectLandingCandidateDto;
}

/** The coordinator's question bound to the Wikova candidate (frame D), as `GET /open-items` serves it. */
export function wikovaBoundQuestion(over: Partial<ProjectOpenItemRow> = {}): ProjectOpenItemRow {
  return {
    itemId: '35WikovaQuestion0001',
    kind: 'COORDINATOR_QUESTION',
    title: 'How should this land?',
    detailLine: null,
    question: {
      question: 'Check 7 needs uploaded screenshots, but the policy forbids uploads. All 32 iPhone and iPad tests passed on the Mac. How should this land?',
      options: [
        { label: 'Allow uploads for this check', description: 'Change the landing policy, re-run check 7, then land.' },
        { label: 'Land on local evidence', description: 'Merges tree 01e76c4 into main now. Screenshots stay on the Mac mini.' },
        { label: "Don't land this work", description: "The coordinator stops and won't resubmit it." },
      ],
      recommendedOption: 1,
      blocksTaskIds: [],
      ifUnanswered: null,
    },
    assignee: 'OWNER',
    waitingSince: '2026-12-12T02:20:00.000Z',
    landingCandidateId: WIKOVA_CANDIDATE_ID,
    landingApproval: {
      candidateId: WIKOVA_CANDIDATE_ID,
      candidateTreeSha: WIKOVA_TREE,
      policyRevision: 4,
      approveOption: 1,
    },
    ...over,
  } as ProjectOpenItemRow;
}
