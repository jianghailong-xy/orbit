// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  ProjectLandingCandidateDto,
  ProjectLandingPolicySummary,
  ProjectLandingsResponse,
  ProjectPromotionView,
} from '@orbit/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import {
  activeLandingsPollInterval,
  isActiveCandidateClaimed,
  mountedLandingCandidateIds,
  parseLandingSubmitCandidateCall,
  resolveLineageCandidate,
} from '../lib/landingPolicy';
import { InlineLandingCard } from './InlineLandingCard';
import { ProjectMergeStrip, ProjectPromotionSlot } from './ProjectMergeStrip';
import { SessionProjectIdCtx, Transcript, turnNeedsReader } from './Transcript';

vi.mock('../api', () => ({
  api: vi.fn(),
  fetchAttachmentObjectUrl: vi.fn().mockRejectedValue(new Error('offline')),
}));

const apiMock = vi.mocked(api);
const PROJECT_ID = '35ProjPhase2000000001';
const LANDING_SESSION_ID = '35LsessPhase200000001';
const POLICY_SESSION_ID = '35PsessPhase200000001';
const VERIFIER_SESSION_ID = '35VsessPhase200000001';

const SEALED_POLICY: ProjectLandingPolicySummary = {
  policyRevision: 2,
  authority: 'AUTOMATIC',
  policyText: 'Run unit tests and typecheck before landing.',
  hardGuardrails: [],
  upstreamRef: 'refs/heads/main',
  confirmedAt: '2026-12-10T01:00:00.000Z',
  updatedAt: '2026-12-10T01:00:00.000Z',
};

function makeCandidate(over: Partial<ProjectLandingCandidateDto> = {}): ProjectLandingCandidateDto {
  return {
    id: '35CandPhase2000000001',
    projectId: PROJECT_ID,
    landingId: '35LandPhase2000000001',
    landingSessionId: LANDING_SESSION_ID,
    serialKey: 'main',
    upstreamRef: 'refs/heads/main',
    baseSha: '1111111aaaaaaa',
    sourceTaskIds: ['task-a', 'task-b'],
    sourceCommits: [],
    candidateCommitSha: '2222222bbbbbbb',
    candidateTreeSha: '3333333ccccccc',
    currentJobId: 'job-shell-1',
    currentJobState: 'RUNNING',
    state: 'VERIFYING',
    policyRevision: 2,
    policySessionId: POLICY_SESSION_ID,
    plan: {
      id: '35PlanPhase2000000001',
      candidateId: '35CandPhase2000000001',
      candidateCommitSha: '2222222bbbbbbb',
      candidateTreeSha: '3333333ccccccc',
      riskLevel: 'LOW',
      rationale: 'Verify unit tests and UI check.',
      staticDiffFindings: [],
      wikiSourcesUsed: [],
      explicitlySkipped: [],
      requiresOwnerNote: null,
      createdAt: '2026-12-11T04:00:00.000Z',
      steps: [
        {
          id: 'step-shell',
          planId: 'plan-1',
          candidateId: 'cand-1',
          stageIndex: 0,
          kind: 'SHELL',
          name: 'Unit tests',
          why: 'Verify regressions',
          spec: { kind: 'SHELL', id: 's1', name: 'Unit tests', command: 'npm test', why: 'Verify regressions' },
          fromHardGuardrail: false,
          status: 'PASSED',
          integrationJobId: 'job-shell-1',
          verifierSessionId: null,
          verifierRetryCount: 0,
          reusedStepId: null,
          originalReceiptBaseSha: null,
          exitCode: 0,
          summary: null,
          evidenceFileIds: [],
          outputMovedAt: '2026-12-11T04:01:00.000Z',
          quiet: false,
          quietSeconds: null,
          startedAt: '2026-12-11T04:00:10.000Z',
          finishedAt: '2026-12-11T04:01:00.000Z',
        },
        {
          id: 'step-agent',
          planId: 'plan-1',
          candidateId: 'cand-1',
          stageIndex: 1,
          kind: 'AGENT_CHECK',
          name: 'Visual smoke check',
          why: 'Confirm layout',
          spec: { kind: 'AGENT_CHECK', id: 'a1', name: 'Visual smoke check', instructions: 'Check layout', why: 'Confirm layout' },
          fromHardGuardrail: false,
          status: 'RUNNING',
          integrationJobId: null,
          verifierSessionId: VERIFIER_SESSION_ID,
          verifierRetryCount: 0,
          reusedStepId: null,
          originalReceiptBaseSha: null,
          exitCode: null,
          summary: null,
          evidenceFileIds: [],
          outputMovedAt: '2026-12-11T04:02:00.000Z',
          quiet: false,
          quietSeconds: null,
          startedAt: '2026-12-11T04:01:05.000Z',
          finishedAt: null,
        },
      ],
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
    createdAt: '2026-12-11T04:00:00.000Z',
    settledAt: null,
    ...over,
  };
}

function makeLegacyPromotion(): ProjectPromotionView {
  return {
    promotionId: 'promo-legacy-1',
    sourceKind: 'PROJECT_BRANCH',
    sourceRef: 'refs/heads/project/legacy',
    upstreamRef: 'refs/heads/main',
    sourceSha: 'abc1234def5678',
    upstreamSha: '00000001111111',
    commitsAhead: 2,
    filesChanged: 3,
    taskIds: ['t1'],
    tasks: [{ taskId: 't1', title: 'Legacy task' }],
    state: 'READY',
    askedAt: '2026-12-11T03:50:00.000Z',
    blockedReason: null,
    checks: [],
    conflicts: [],
    landsAs: 'FAST_FORWARD',
    testedTreeSha: '3333333ccccccc',
    execution: null,
    recheck: null,
    recheckedAt: null,
    merged: null,
    decidedAt: null,
  };
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function mount(element: JSX.Element, qc: QueryClient): Promise<HTMLDivElement> {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const node = document.createElement('div');
  document.body.appendChild(node);
  container = node;
  root = createRoot(node);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>{element}</QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 10));
  });
  return node;
}

afterEach(async () => {
  apiMock.mockReset();
  const mounted = root;
  root = null;
  if (mounted) {
    await act(async () => mounted.unmount());
  }
  container?.remove();
  container = null;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

describe('Single-slot Project Merge takeover (ProjectMergeStrip & ProjectPromotionSlot)', () => {
  it('renders CandidateReceiptCard with 5-stage strip, Turn 1 notes, Log/Watch links, Quiet badge, and Cancel for an active candidate without polling legacy /merge', async () => {
    const activeCand = makeCandidate({ quiet: true, quietSeconds: 960 });
    apiMock.mockImplementation(async (path: string) => {
      if (path === `/projects/${PROJECT_ID}/landings?state=active`) {
        return { projectId: PROJECT_ID, landingPolicy: SEALED_POLICY, candidates: [activeCand] } satisfies ProjectLandingsResponse;
      }
      if (path === `/projects/${PROJECT_ID}/integration`) {
        return { line: 'MAIN', ref: 'main', upstreamRef: 'main', integratingCount: 1, queuedCount: 0, mergeCheckOnTip: 'UNKNOWN', inFlight: null, activeCandidate: { candidateId: activeCand.id, state: 'VERIFYING', upstreamRef: 'main', taskCount: 2, startedAt: activeCand.createdAt, stepProgress: { completed: 1, total: 2 }, quiet: true, quietSeconds: 960 } };
      }
      throw new Error(`Unexpected API request: ${path}`);
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const node = await mount(<ProjectPromotionSlot projectId={PROJECT_ID} />, qc);

    expect(node.querySelector('#promotion')).not.toBeNull();
    expect(node.querySelector('[data-stage-strip="true"]')).not.toBeNull();
    expect(node.querySelector('[data-policy-turn="1"]')).not.toBeNull();
    expect(node.textContent).toContain('Transcript ›');
    expect(node.textContent).toContain('Unit tests');
    expect(node.textContent).toContain('Watch ›');
    expect(node.textContent).toContain('QUIET · Quiet for 16m');
    expect(node.textContent).toContain('Cancel');

    const requestedPaths = apiMock.mock.calls.map(([p]) => p);
    expect(requestedPaths).toContain(`/projects/${PROJECT_ID}/landings?state=active`);
    expect(requestedPaths.some((p) => p.includes('/promotions/current') || p.includes('/merge'))).toBe(false);
  });

  it('draws the compact card in the project column, with the receipt behind Details', async () => {
    const activeCand = makeCandidate({ quiet: true, quietSeconds: 960 });
    apiMock.mockImplementation(async (path: string) => {
      if (path === `/projects/${PROJECT_ID}/landings?state=active`) {
        return { projectId: PROJECT_ID, landingPolicy: SEALED_POLICY, candidates: [activeCand] } satisfies ProjectLandingsResponse;
      }
      if (path === `/projects/${PROJECT_ID}/integration`) {
        return { line: 'MAIN', ref: 'main', upstreamRef: 'main', integratingCount: 1, queuedCount: 0, mergeCheckOnTip: 'UNKNOWN', inFlight: null, activeCandidate: null };
      }
      throw new Error(`Unexpected API request: ${path}`);
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const node = await mount(<ProjectMergeStrip projectId={PROJECT_ID} onOpenCoordinator={null} />, qc);

    expect(node.querySelector('.session-project-merge-candidate .is-compact-card')).not.toBeNull();
    expect(node.querySelector('[data-landing-details="true"]')).not.toBeNull();
    expect(node.querySelector('[data-policy-turn="1"]')).toBeNull();
    expect(node.textContent).not.toContain('Transcript ›');
  });

  it('renders null with zero chrome and NEVER polls legacy GET /projects/:id/merge when settled on a sealed Agent-First project', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === `/projects/${PROJECT_ID}/landings?state=active`) {
        // Even if a terminal candidate ever appeared in response, slot must ignore it.
        return {
          projectId: PROJECT_ID,
          landingPolicy: SEALED_POLICY,
          candidates: [makeCandidate({ state: 'LANDED', settledAt: '2026-12-11T04:05:00.000Z' })],
        } satisfies ProjectLandingsResponse;
      }
      if (path === `/projects/${PROJECT_ID}/integration`) {
        return { line: 'MAIN', ref: 'main', upstreamRef: 'main', integratingCount: 0, queuedCount: 0, mergeCheckOnTip: 'PASSING', inFlight: null, activeCandidate: null };
      }
      throw new Error(`Unexpected API request: ${path}`);
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const stripNode = await mount(<ProjectMergeStrip projectId={PROJECT_ID} onOpenCoordinator={null} />, qc);
    expect(stripNode.innerHTML).toBe('');

    const requestedPaths = apiMock.mock.calls.map(([p]) => p);
    expect(requestedPaths).toContain(`/projects/${PROJECT_ID}/landings?state=active`);
    expect(requestedPaths.some((p) => p.includes('/promotions/current') || p.includes('/merge'))).toBe(false);
  });

  it('preserves legacy ProjectMergeStrip unchanged when no Landing Policy is sealed', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === `/projects/${PROJECT_ID}/landings?state=active`) {
        return { projectId: PROJECT_ID, landingPolicy: null, candidates: [] } satisfies ProjectLandingsResponse;
      }
      if (path === `/projects/${PROJECT_ID}/integration`) {
        return { line: 'PROJECT_BRANCH', ref: 'project/legacy', upstreamRef: 'main', integratingCount: 0, queuedCount: 0, mergeCheckOnTip: 'PASSING', inFlight: null, activeCandidate: null };
      }
      if (path === `/projects/${PROJECT_ID}/promotions/current`) {
        return makeLegacyPromotion();
      }
      if (path === `/projects/${PROJECT_ID}`) {
        return { id: PROJECT_ID, acceptanceCriteriaItems: [] };
      }
      return null;
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const node = await mount(<ProjectMergeStrip projectId={PROJECT_ID} onOpenCoordinator={null} />, qc);

    expect(node.querySelector('[data-shape="asking"]')).not.toBeNull();
    expect(node.textContent).toContain('Merge to main');
    expect(apiMock.mock.calls.map(([p]) => p)).toContain(`/projects/${PROJECT_ID}/promotions/current`);
  });

  it('polls active landings at 4s ONLY when integration jobs or an active candidate exist, and is event-driven otherwise', () => {
    expect(activeLandingsPollInterval({ activeJobCount: 1 }, null)).toBe(4_000);
    expect(activeLandingsPollInterval({ integratingCount: 0, queuedCount: 1 }, null)).toBe(4_000);
    expect(activeLandingsPollInterval({
      activeJobCount: 0,
      activeCandidate: { state: 'AWAITING_OWNER' },
    }, null)).toBe(4_000);
    expect(activeLandingsPollInterval({ activeJobCount: 0, activeCandidate: null }, {
      projectId: PROJECT_ID,
      landingPolicy: SEALED_POLICY,
      candidates: [makeCandidate({ state: 'VERIFYING' })],
    })).toBe(4_000);
    expect(activeLandingsPollInterval({ activeJobCount: 0, integratingCount: 0, queuedCount: 0, activeCandidate: null }, {
      projectId: PROJECT_ID,
      landingPolicy: SEALED_POLICY,
      candidates: [],
    })).toBe(false);
    expect(activeLandingsPollInterval({ activeJobCount: 0, integratingCount: 0, queuedCount: 0, activeCandidate: null }, {
      projectId: PROJECT_ID,
      landingPolicy: SEALED_POLICY,
      candidates: [makeCandidate({ state: 'LANDED' })],
    })).toBe(false);
  });
});

describe('InlineLandingCard Smart Catch-Up lineage & projectId fallback', () => {
  it('follows latestInLineage from superseded C1 to active catch-up child C2 with Smart Catch-Up banner', async () => {
    const c1 = makeCandidate({ id: 'cand-c1', state: 'SUPERSEDED', settledAt: '2026-12-11T04:02:00.000Z' });
    const c2 = makeCandidate({
      id: 'cand-c2',
      state: 'VERIFYING',
      catchUpFromId: 'cand-c1',
      catchUpAttempt: 1,
      baseSha: '9999999ddddddd',
      candidateTreeSha: '8888888eeeeeee',
    });

    expect(resolveLineageCandidate({
      projectId: PROJECT_ID,
      landingPolicy: SEALED_POLICY,
      candidates: [c1],
      latestInLineage: c2,
    })?.id).toBe('cand-c2');

    apiMock.mockImplementation(async (path: string) => {
      if (path === `/projects/${PROJECT_ID}/landings?candidateId=cand-c1`) {
        return {
          projectId: PROJECT_ID,
          landingPolicy: SEALED_POLICY,
          candidates: [c1],
          latestInLineage: c2,
        } satisfies ProjectLandingsResponse;
      }
      throw new Error(`Unexpected API request: ${path}`);
    });

    const onResolved = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const node = await mount(
      <InlineLandingCard projectId={PROJECT_ID} candidateId="cand-c1" onResolvedCandidate={onResolved} />,
      qc,
    );

    expect(node.querySelector('[data-candidate-id="cand-c2"]')).not.toBeNull();
    expect(node.querySelector('[data-candidate-state="VERIFYING"]')).not.toBeNull();
    expect(node.querySelector('[data-smart-catchup="true"]')).not.toBeNull();
    expect(node.textContent).toContain('Smart Catch-Up');
    expect(onResolved).toHaveBeenCalledWith('cand-c2');
  });

  it('prefers projectId from SubmitLandingCandidateResponse, falling back to tool input then session project', () => {
    expect(parseLandingSubmitCandidateCall(
      { projectId: 'from-input', taskIds: ['t1'] },
      JSON.stringify({ projectId: 'from-response', candidateId: 'c1', landingId: 'l1', landingSessionId: 's1', upstreamRef: 'refs/heads/main', sourceTaskIds: ['t1'] }),
      'from-session',
    ).projectId).toBe('from-response');

    expect(parseLandingSubmitCandidateCall(
      { projectId: 'from-input' },
      JSON.stringify({ candidateId: 'c1' }),
      'from-session',
    ).projectId).toBe('from-input');

    expect(parseLandingSubmitCandidateCall(
      {},
      JSON.stringify({ candidateId: 'c1' }),
      'from-session',
    ).projectId).toBe('from-session');
  });
});

describe('OrbitExchangeFold exemption for landing_submit_candidate tool calls', () => {
  it('turnNeedsReader returns true for every spelling of landing_submit_candidate', () => {
    for (const toolName of ['landing_submit_candidate', 'mcp__orbit__landing_submit_candidate', 'orbit__landing_submit_candidate']) {
      expect(turnNeedsReader([
        {
          kind: 'node',
          node: {
            kind: 'tool',
            seq: 2,
            id: 'tu-1',
            name: toolName,
            input: {},
            children: [],
          },
        },
      ])).toBe(true);
    }
  });

  it('never hides an inline landing card inside OrbitExchangeFold in a rendered Transcript', async () => {
    const activeCand = makeCandidate({ id: 'cand-fold-test', state: 'VERIFYING' });
    apiMock.mockImplementation(async (path: string) => {
      if (path === `/projects/${PROJECT_ID}/landings?candidateId=cand-fold-test`) {
        return { projectId: PROJECT_ID, landingPolicy: SEALED_POLICY, candidates: [activeCand] } satisfies ProjectLandingsResponse;
      }
      return null;
    });

    const events = [
      // Turn 1: Orbit-opened wake turn (task finished) that calls landing_submit_candidate with a short reply.
      {
        seq: 1,
        type: 'user',
        ts: '2026-12-11T04:00:00.000Z',
        payload: {
          authoredByOrbit: true,
          text: 'Task finished: Implement feature',
          orbitKind: 'task_done',
          delivery: { kind: 'TASK_DONE', taskId: 'task-a', taskTitle: 'Implement feature' },
        },
      },
      {
        seq: 2,
        type: 'tool_use',
        ts: '2026-12-11T04:00:01.000Z',
        payload: { id: 'tu-submit', name: 'mcp__orbit__landing_submit_candidate', input: {} },
      },
      {
        seq: 3,
        type: 'tool_result',
        ts: '2026-12-11T04:00:02.000Z',
        payload: {
          toolUseId: 'tu-submit',
          content: JSON.stringify({
            projectId: PROJECT_ID,
            candidateId: 'cand-fold-test',
            landingId: '35LandPhase2000000001',
            landingSessionId: LANDING_SESSION_ID,
            upstreamRef: 'refs/heads/main',
            sourceTaskIds: ['task-a'],
          }),
          isError: false,
        },
      },
      {
        seq: 4,
        type: 'assistant_message',
        ts: '2026-12-11T04:00:03.000Z',
        payload: { text: 'Submitted.' },
      },
      // Turn 2: Later user turn so Turn 1 is eligible for OrbitExchangeFold if not exempted.
      {
        seq: 5,
        type: 'user',
        ts: '2026-12-11T04:05:00.000Z',
        payload: { text: 'Thanks' },
      },
      {
        seq: 6,
        type: 'assistant_message',
        ts: '2026-12-11T04:05:05.000Z',
        payload: { text: 'Standing by.' },
      },
    ];

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const node = await mount(
      <SessionProjectIdCtx.Provider value={PROJECT_ID}>
        <Transcript events={events} />
      </SessionProjectIdCtx.Provider>,
      qc,
    );

    expect(node.querySelector('[data-inline-landing-card="cand-fold-test"]')).not.toBeNull();
    expect(node.querySelector('[data-candidate-id="cand-fold-test"]')).not.toBeNull();
    expect(node.textContent).not.toContain('Orbit update handled');
    expect(node.textContent).not.toContain('Orbit updates handled');
  });
});

describe('Coordinator unanchored live tail candidate deduplication', () => {
  const submitEvents = (candidateId: string) => [
    {
      type: 'tool_use',
      payload: { id: 'tu-1', name: 'mcp__orbit__landing_submit_candidate', input: { projectId: PROJECT_ID } },
    },
    {
      type: 'tool_result',
      payload: {
        toolUseId: 'tu-1',
        content: JSON.stringify({ projectId: PROJECT_ID, candidateId, landingId: 'l1', landingSessionId: 's1' }),
        isError: false,
      },
    },
  ];

  it('claims direct candidate IDs and catchUpFromId ancestors, and leaves CLI/unloaded candidates unclaimed', () => {
    const claimed = mountedLandingCandidateIds(submitEvents('cand-1'));
    expect(claimed.has('cand-1')).toBe(true);

    // Direct match -> claimed (zero duplicate)
    expect(isActiveCandidateClaimed({ id: 'cand-1', catchUpFromId: null }, claimed)).toBe(true);

    // Smart Catch-Up child whose ancestor is mounted -> claimed (zero duplicate)
    expect(isActiveCandidateClaimed({ id: 'cand-2', catchUpFromId: 'cand-1' }, claimed)).toBe(true);

    // Multi-hop Smart Catch-Up descendant resolved by mounted InlineLandingCard -> claimed (zero duplicate)
    expect(isActiveCandidateClaimed(
      { id: 'cand-3', catchUpFromId: 'cand-2' },
      claimed,
      new Set(['cand-3']),
    )).toBe(true);

    // CLI/REST submission or candidate >30 turns up in unloaded scrollback -> NOT claimed (renders live tail slot)
    expect(isActiveCandidateClaimed({ id: 'cand-cli-99', catchUpFromId: null }, claimed)).toBe(false);
    expect(isActiveCandidateClaimed({ id: 'cand-1', catchUpFromId: null }, mountedLandingCandidateIds([]))).toBe(false);
  });

  it('ignores errored landing_submit_candidate tool results so failed submissions do not suppress live tail fallback', () => {
    const errored = [
      { type: 'tool_use', payload: { id: 'tu-err', name: 'landing_submit_candidate', input: {} } },
      { type: 'tool_result', payload: { toolUseId: 'tu-err', content: JSON.stringify({ candidateId: 'cand-err' }), isError: true } },
    ];
    expect(mountedLandingCandidateIds(errored).size).toBe(0);
  });
});
