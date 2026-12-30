// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProjectLandingCandidateDto, ProjectLandingPlanStepDto } from '@orbit/shared';
import { describe, expect, it, vi } from 'vitest';
import { CandidateReceiptCard } from './CandidateReceiptCard';

vi.mock('../api', () => ({ api: vi.fn(), fetchAttachmentObjectUrl: vi.fn() }));

const NOW = Date.parse('2026-12-12T04:03:00.000Z');

function shellStep(
  id: string,
  over: Partial<ProjectLandingPlanStepDto> & { sandbox?: { kind?: 'macos' | 'windows'; image?: string; cpu?: number } } = {},
): ProjectLandingPlanStepDto {
  const { sandbox, ...rest } = over;
  return {
    id,
    planId: 'plan',
    candidateId: 'cand',
    stageIndex: 0,
    kind: 'SHELL',
    name: `Step ${id}`,
    why: 'w',
    spec: { kind: 'SHELL', id, name: `Step ${id}`, command: 'npm test', why: 'w', ...(sandbox ? { sandbox } : {}) },
    fromHardGuardrail: false,
    status: 'PASSED',
    integrationJobId: `job-${id}`,
    verifierSessionId: null,
    verifierRetryCount: 0,
    reusedStepId: null,
    originalReceiptBaseSha: null,
    exitCode: 0,
    summary: null,
    evidenceFileIds: [],
    outputMovedAt: null,
    quiet: false,
    quietSeconds: null,
    startedAt: '2026-12-12T04:00:10.000Z',
    finishedAt: '2026-12-12T04:01:40.000Z',
    ...rest,
  } as ProjectLandingPlanStepDto;
}

function candidate(steps: ProjectLandingPlanStepDto[], over: Partial<ProjectLandingCandidateDto> = {}): ProjectLandingCandidateDto {
  return {
    id: '35CandSandbox00000001',
    projectId: 'P',
    landingId: 'L',
    landingSessionId: 'LS',
    serialKey: 'main',
    upstreamRef: 'refs/heads/main',
    baseSha: '1111111aaaaaaa',
    sourceTaskIds: ['t1'],
    sourceCommits: [],
    candidateCommitSha: '2222222bbbbbbb',
    candidateTreeSha: '3333333ccccccc',
    state: 'VERIFYING',
    policyRevision: 1,
    policySessionId: 'PS',
    plan: {
      id: 'plan',
      candidateId: 'cand',
      candidateCommitSha: '2222222bbbbbbb',
      candidateTreeSha: '3333333ccccccc',
      riskLevel: 'LOW',
      rationale: 'r',
      staticDiffFindings: [],
      wikiSourcesUsed: [],
      explicitlySkipped: [],
      requiresOwnerNote: null,
      createdAt: '2026-12-12T04:00:00.000Z',
      steps,
    },
    gateVerdict: null,
    gateSummary: null,
    landedSha: null,
    landedAt: null,
    catchUpAttempt: 0,
    catchUpFromId: null,
    failureCode: null,
    failureDetail: null,
    pullRequest: null,
    quiet: false,
    quietSeconds: null,
    createdAt: '2026-12-12T04:00:00.000Z',
    settledAt: null,
    ...over,
  } as ProjectLandingCandidateDto;
}

function render(c: ProjectLandingCandidateDto): HTMLElement {
  const html = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <CandidateReceiptCard candidate={c} projectId="P" variant="inline" now={NOW} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const host = document.createElement('div');
  host.innerHTML = html;
  return host;
}

function badgeOf(host: HTMLElement, stepId: string): HTMLElement | null {
  const rows = [...host.querySelectorAll<HTMLElement>('.candidate-step-row')];
  const row = rows.find((r) => r.textContent?.includes(`Step ${stepId}`));
  if (!row) throw new Error(`no row for ${stepId}`);
  return row.querySelector<HTMLElement>('[data-step-sandbox="true"]');
}

describe('CandidateReceiptCard Sandbox badge (agent-first-landing.md §6.4.1)', () => {
  it('marks only the SHELL step that runs in a sandbox, plain "Sandbox" for the default image', () => {
    const host = render(candidate([shellStep('host'), shellStep('box', { sandbox: {} })]));
    expect(badgeOf(host, 'host')).toBeNull();
    const badge = badgeOf(host, 'box');
    expect(badge?.textContent).toBe('Sandbox');
    expect(badge?.getAttribute('title')).toBe('Runs in a fresh Orbit sandbox (default image).');
  });

  it("shows a custom image's last segment and a set CPU, with the full reference in the title", () => {
    const host = render(
      candidate([shellStep('box', { status: 'RUNNING', finishedAt: null, sandbox: { image: 'ghcr.io/acme/ci-node:22-bookworm', cpu: 2 } })]),
    );
    const badge = badgeOf(host, 'box');
    expect(badge?.textContent).toBe('Sandbox· ci-node:22-bookworm · 2 CPU');
    expect(badge?.querySelector('.candidate-sandbox-image')?.textContent).toBe('· ci-node:22-bookworm · 2 CPU');
    expect(badge?.getAttribute('title')).toBe('Runs in a fresh Orbit sandbox: ghcr.io/acme/ci-node:22-bookworm · 2 CPU');
  });

  it('names the system when it is not Linux', () => {
    const badge = badgeOf(render(candidate([shellStep('box', { sandbox: { kind: 'macos' } })])), 'box');
    expect(badge?.textContent).toBe('Sandbox· macOS');
    expect(badge?.getAttribute('title')).toBe('Runs in a fresh Orbit sandbox: macOS');
  });

  it('keeps the badge to one word on a details line, and names the image in the opened check', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const step = shellStep('box', { integrationJobId: null, sandbox: { image: 'ghcr.io/acme/ci-node:22-bookworm', cpu: 2 } });
    const host = document.createElement('div');
    const root = createRoot(host);
    act(() => root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <CandidateReceiptCard candidate={candidate([step])} projectId="P" variant="inline" now={NOW} details />
        </MemoryRouter>
      </QueryClientProvider>,
    ));
    expect(badgeOf(host, 'box')?.textContent).toBe('Sandbox');
    act(() => host.querySelector<HTMLButtonElement>('.candidate-step-toggle')!.click());
    expect(host.querySelector('[data-step-opened="box"]')?.textContent)
      .toContain('Runs in a fresh Orbit sandbox: ghcr.io/acme/ci-node:22-bookworm · 2 CPU');
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  it('says how long a check has been quiet once on a details line', () => {
    const step = shellStep('box', { status: 'RUNNING', finishedAt: null, quiet: true, quietSeconds: 1860, sandbox: {} });
    const host = document.createElement('div');
    host.innerHTML = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <CandidateReceiptCard
            candidate={candidate([step], { currentJobId: 'job-box', currentJobState: 'RUNNING' })}
            projectId="P" variant="inline" now={NOW} details
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(host.querySelector('.candidate-step-line [data-quiet="true"]')?.textContent).toBe('Quiet for 31m');
  });

  it('titles a STEP_SANDBOX_FAILED candidate by the sandbox, not as a failed shell check', () => {
    const failed = shellStep('box', {
      status: 'FAILED',
      exitCode: null,
      summary: 'SANDBOX_PROVISION_FAILED: the sandbox was not running after 25m0s (last PROVISIONING)',
      sandbox: {},
    });
    const host = render(candidate([failed], { state: 'FAILED', failureCode: 'STEP_SANDBOX_FAILED', settledAt: '2026-12-12T04:26:00.000Z' }));
    expect(host.querySelector('.candidate-receipt-title')?.textContent).toContain("Landing blocked · Sandbox couldn't run a check");
    expect(badgeOf(host, 'box')).not.toBeNull();

    const shellFailed = render(candidate([{ ...failed, summary: 'exit 1' }], { state: 'FAILED', failureCode: 'CHECK_FAILED' }));
    expect(shellFailed.querySelector('.candidate-receipt-title')?.textContent).toContain('Landing blocked · Shell check failed');
  });
});

it('distinguishes a stranded prepare from a quiet runner job', () => {
  const prepare = candidate([], { state: 'PREPARING', quiet: true, quietSeconds: 1200 });
  const stranded = render(prepare);
  expect(stranded.textContent).toContain('No active job');
  const cancel = [...stranded.querySelectorAll('button')].find(button => button.textContent === 'Cancel');
  expect(cancel?.disabled).toBe(false);
  expect(stranded.querySelector('.anticon-loading')).toBeNull();
  expect(stranded.textContent).not.toContain('QUIET');
  const running = render({ ...prepare, currentJobId: 'prepare-job', currentJobState: 'RUNNING' });
  expect(running.textContent).toContain('QUIET');
  expect(running.querySelector('.anticon-loading')).not.toBeNull();
});

it('does not animate a running shell step whose job already finished', () => {
  const stranded = render(candidate([shellStep('old', { status: 'RUNNING', quiet: true })], {
    currentJobId: 'job-old', currentJobState: 'READY',
  }));
  expect(stranded.textContent).toContain('Waiting for job result to be applied');
  expect(stranded.querySelector('.anticon-loading')).toBeNull();
  expect(stranded.textContent).not.toContain('QUIET');
});

it('describes a newly created prepare without diagnosing a stall during the grace period', () => {
  const fresh = render(candidate([], { state: 'PREPARING', createdAt: new Date(NOW - 1000).toISOString() }));
  expect(fresh.querySelector('.candidate-status-pill')?.textContent).toBe('No active job');
  expect(fresh.textContent).not.toContain('Not progressing');
});

it.each([
  ['between stages', [shellStep('done'), shellStep('next', { stageIndex: 1, status: 'PENDING', integrationJobId: null })]],
  ['before dispatching an agent check', [shellStep('agent', { kind: 'AGENT_CHECK', status: 'PENDING', integrationJobId: null })]],
  ['after the last shell step finishes', [shellStep('done')]],
] as const)('shows verification pending %s', (_scenario, steps) => {
  const card = render(candidate([...steps]));
  expect(card.querySelector('.candidate-status-pill')?.textContent).toBe('Verification pending');
  expect(card.querySelector('.anticon-loading')).toBeNull();
  expect(card.textContent).not.toContain('Not progressing');
});

it('shows verification while the agent session is being spawned', () => {
  const agent = shellStep('agent', { kind: 'AGENT_CHECK', status: 'RUNNING', integrationJobId: null, verifierSessionId: '00000000-0000-4000-8000-000000000001' });
  const card = render(candidate([agent]));
  expect(card.querySelector('.candidate-status-pill')?.textContent).toContain('Verifying');
  expect(card.textContent).not.toContain('Not progressing');
});
