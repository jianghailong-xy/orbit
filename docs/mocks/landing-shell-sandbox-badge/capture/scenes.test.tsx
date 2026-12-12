// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { writeFileSync } from 'node:fs';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { it, vi } from 'vitest';
import { CandidateReceiptCard } from './CandidateReceiptCard';

vi.mock('../api', () => ({ api: vi.fn(), fetchAttachmentObjectUrl: vi.fn() }));

const NOW = Date.parse('2026-12-12T04:03:00.000Z');
type Over = { status: string; sandbox?: Record<string, unknown>; summary?: string | null; exitCode?: number | null; fin?: string | null; guard?: boolean };
function shell(id: string, stage: number, name: string, command: string, o: Over) {
  return {
    id, planId: 'p', candidateId: 'c', stageIndex: stage, kind: 'SHELL', name, why: 'w',
    spec: { kind: 'SHELL', id, name, command, why: 'w', ...(o.sandbox ? { sandbox: o.sandbox } : {}) },
    fromHardGuardrail: !!o.guard, status: o.status, integrationJobId: 'j-' + id, verifierSessionId: null,
    verifierRetryCount: 0, reusedStepId: null, originalReceiptBaseSha: null, exitCode: o.exitCode ?? null,
    summary: o.summary ?? null, evidenceFileIds: [], outputMovedAt: null, quiet: false, quietSeconds: null,
    startedAt: o.status === 'PENDING' ? null : '2026-12-12T04:00:10.000Z',
    finishedAt: o.fin === undefined ? (o.status === 'RUNNING' || o.status === 'PENDING' ? null : '2026-12-12T04:01:40.000Z') : o.fin,
  };
}
function cand(state: string, steps: unknown[], extra: Record<string, unknown> = {}) {
  return {
    id: '35CandSbx000000000001', projectId: 'P', landingId: 'L', landingSessionId: 'LS', serialKey: 'main',
    upstreamRef: 'refs/heads/main', baseSha: '1111111aaaaaaa', sourceTaskIds: ['t1', 't2'], sourceCommits: [],
    candidateCommitSha: '2222222bbbbbbb', candidateTreeSha: '3333333ccccccc', state, policyRevision: 2,
    policySessionId: 'PS',
    plan: { id: 'plan', candidateId: 'c', candidateCommitSha: '2222222bbbbbbb', candidateTreeSha: '3333333ccccccc',
      riskLevel: 'LOW', rationale: 'Unit tests in a clean sandbox; typecheck on the runner.', staticDiffFindings: [],
      wikiSourcesUsed: [], explicitlySkipped: [], requiresOwnerNote: null, createdAt: '2026-12-12T04:00:00.000Z', steps },
    gateVerdict: null, gateSummary: null, landedSha: null, landedAt: null, catchUpAttempt: 0, catchUpFromId: null,
    failureCode: null, failureDetail: null, pullRequest: null, quiet: false, quietSeconds: null,
    createdAt: '2026-12-12T04:00:00.000Z', settledAt: null, ...extra,
  };
}
const SB = {};
const SB_CUSTOM = { image: 'ghcr.io/acme/ci-node:22-bookworm', cpu: 2 };
const scenes: Record<string, unknown> = {
  passed: cand('VERIFYING', [
    shell('s1', 0, 'Typecheck', 'npm run typecheck', { status: 'PASSED', exitCode: 0 }),
    shell('s2', 0, 'Unit tests', 'npm test', { status: 'PASSED', exitCode: 0, sandbox: SB }),
    shell('s3', 1, 'Lint (guardrail)', 'npm run lint', { status: 'RUNNING', guard: true }),
  ]),
  custom: cand('VERIFYING', [
    shell('s1', 0, 'Typecheck', 'npm run typecheck', { status: 'PASSED', exitCode: 0 }),
    shell('s2', 0, 'Integration tests', 'npm run test:integration', { status: 'RUNNING', sandbox: SB_CUSTOM }),
  ]),
  failed: cand('FAILED', [
    shell('s1', 0, 'Unit tests', 'npm test', { status: 'FAILED', sandbox: SB_CUSTOM,
      summary: 'SANDBOX_PROVISION_FAILED: the sandbox was not running after 25m0s (last PROVISIONING)' }),
    shell('s2', 1, 'Build', 'npm run build', { status: 'SKIPPED_UPSTREAM_FAIL', fin: '2026-12-12T04:01:40.000Z',
      summary: "Skipped because an earlier step's sandbox could not run it (STEP_SANDBOX_FAILED)." }),
  ], { failureCode: 'STEP_SANDBOX_FAILED', settledAt: '2026-12-12T04:26:00.000Z' }),
};
it('renders sandbox badge mock scenes', () => {
  const out: Record<string, string> = {};
  for (const [k, c] of Object.entries(scenes)) {
    for (const variant of ['window', 'inline'] as const) {
      out[`${k}-${variant}`] = renderToStaticMarkup(
        <QueryClientProvider client={new QueryClient()}><MemoryRouter>
          <CandidateReceiptCard candidate={c as never} projectId="P" variant={variant} now={NOW} defaultExpanded />
        </MemoryRouter></QueryClientProvider>,
      );
    }
  }
  writeFileSync('/mnt/tmp/sbx-badge/scenes.json', JSON.stringify(out));
});
