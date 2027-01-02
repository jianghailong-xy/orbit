// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectLandingCandidateDto } from '@orbit/shared';
import { api, fetchAttachment } from '../api';
import { closeLandingPanel } from '../lib/landingPanel';
import { LandingPanelHost } from '../test/LandingPanelHost';
import { Transcript, type RunEvent } from './Transcript';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    api: vi.fn(),
    // The verifier's screenshot is stored; every other file answers 404 (and draws no tile).
    fetchAttachment: vi.fn(async (id: string) => {
      if (id !== '4Hk1yFe1Kt1kI1YVMuLJLi') throw Object.assign(new Error('404 Not Found'), { status: 404 });
      return { blob: new Blob(['x'], { type: 'image/png' }), mime: 'image/png', fileName: 'mobile-375px-overflow.png' };
    }),
  };
});

/**
 * A failed landing handed to the session that wrote the work (revision 42, §12.5 W6; board landing-fix-own-session
 * web a ①): Orbit's card, from the turn's own words — never the reader's bubble.
 */

const TURN = [
  'Orbit could not land your work for "A10c · Notification cold start drops the session" on project/34ZZnCsCFp.',
  '',
  'Conflict while rebasing onto project/34ZZnCsCFp at 41ac9e0:',
  'app/notify/ColdStartRouter.kt, app/session/SessionListStore.kt',
  '',
  'Nothing was pushed. project/34ZZnCsCFp is unchanged.',
  '',
  'Fix it on your own branch, in this checkout:',
  '1. Merge project/34ZZnCsCFp into your branch and resolve what conflicts.',
  '2. Run what failed until it passes.',
  '3. Commit, then end your turn.',
  '',
  'Orbit lands the new commit and runs the checks again by itself. Do not push project/34ZZnCsCFp.',
  'If this is not yours to fix, end your turn without committing and say why; the project\'s coordinator takes it from there.',
  'The full record: landing 4Hk1yFe1Kt1kI1YVMuLJLi.',
].join('\n');

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => { closeLandingPanel(); root.unmount(); });
  container.remove();
  vi.mocked(api).mockReset();
});

function mount(events: RunEvent[]) {
  act(() => root.render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter><Transcript events={events} /><LandingPanelHost /></MemoryRouter>
    </QueryClientProvider>,
  ));
}

describe('the landing-fix turn', () => {
  it('draws as Orbit’s landing card, not as the reader’s bubble', () => {
    mount([
      { seq: 1, type: 'user', turnId: 't1', ts: '2026-11-20T02:02:31Z', payload: { text: TURN } },
      { seq: 2, type: 'assistant', turnId: 't1', ts: '2026-11-20T02:08:50Z', payload: { text: 'Committed 4be19c2.' } },
    ]);
    const card = container.querySelector<HTMLElement>('.landing-fix-card');
    expect(card?.getAttribute('data-help-error')).toBe('landing.conflict');
    expect(card?.querySelector('[data-help-article="when-a-merge-fails"]')).not.toBeNull();
    expect(container.querySelector('.chat-user')).toBeNull();
    const text = card!.textContent ?? '';
    expect(text).toContain('FROM ORBIT · LANDING');
    expect(text).toContain('Conflict');
    expect(text).toContain('Orbit could not land your work on project/34ZZnCsCFp');
    expect(text).toContain('Conflict while rebasing onto the project branch at 41ac9e0. Nothing was pushed.');
    expect(card!.querySelector('.landing-fix-card-files')?.textContent).toBe('app/notify/ColdStartRouter.kt\napp/session/SessionListStore.kt');
    expect([...card!.querySelectorAll('.landing-fix-card-steps li')].map((li) => li.textContent)).toEqual([
      'Merge the project branch into your branch and resolve what conflicts.',
      'Run what failed until it passes.',
      'Commit, then end your turn.',
    ]);
    const open = card!.querySelector<HTMLAnchorElement>('.landing-fix-card-open');
    expect(open).toBeNull();
  });

  it('leaves a person’s own words that merely quote the first line as their bubble', () => {
    mount([{ seq: 1, type: 'user', turnId: 't1', ts: '2026-11-20T02:02:31Z', payload: { text: 'Why did it say "Orbit could not land your work"?' } }]);
    expect(container.querySelector('.landing-fix-card')).toBeNull();
  });

  it('renders AGENT_CHECK failure findings and annotated screenshots inside LandingFixCard', async () => {
    const AGENT_FIX_TURN = [
      'Orbit could not land your work for "Web Settings & Start UI" into main (candidate candB62Id123456789012).',
      '',
      'Failing runtime verifier check(s):',
      '- Browser visual check · Mobile 375px (FAILED): Horizontal overflow on policy box (+28px) in LandingPolicyCard.',
      '',
      'Copied verifier evidence attached to this turn (readable via file_fetch):',
      '- mobile-375px-overflow.png — Annotated failing element (image/png, fileId: 4Hk1yFe1Kt1kI1YVMuLJLi, step: Browser visual check · Mobile 375px)',
      '- run.log (text/plain, fileId: 4Hk1yFe1Kt1kI1YVMuLJLk, step: Browser visual check · Mobile 375px)',
      '',
      'Nothing was merged. main is unchanged.',
      '',
      'Fix it on your own branch, in this checkout:',
      '1. Address the failure above and verify your fix locally.',
      '2. Commit your fix, then end your turn.',
      '',
      'Orbit will automatically stage your new commit and create the next landing candidate generation. Do not push main.',
      'If this is not yours to fix, end your turn without committing and say why; the project coordinator will take over.',
      'The full record: landing 4Hk1yFe1Kt1kI1YVMuLJLi.',
    ].join('\n');

    mount([
      { seq: 1, type: 'user', turnId: 't1', ts: '2026-12-08T02:02:31Z', payload: { text: AGENT_FIX_TURN } },
    ]);

    const card = container.querySelector<HTMLElement>('.landing-fix-card');
    expect(card).not.toBeNull();
    expect(card!.getAttribute('data-landing-fix')).toBe('AGENT_CHECK_FAILED');
    expect(card!.getAttribute('data-help-error')).toBe('landing.checks-failed');
    const text = card!.textContent ?? '';
    expect(text).toContain('Agent check failed');
    expect(text).toContain('Browser visual check · Mobile 375px');
    expect(text).toContain('Horizontal overflow on policy box (+28px) in LandingPolicyCard.');
    expect(text).toContain('Nothing was merged.');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // One row for the check, its failure said once (above it); the log is not even read.
    const row = card!.querySelector<HTMLElement>('.candidate-shots-row')!;
    expect(row.classList.contains('is-failed')).toBe(true);
    expect(row.textContent!.trim()).toBe('Browser visual check · Mobile 375px 1 screenshot');
    expect(vi.mocked(fetchAttachment)).not.toHaveBeenCalledWith('4Hk1yFe1Kt1kI1YVMuLJLk');
    // The viewer covers the card, so it says the failure.
    await act(async () => row.querySelector<HTMLElement>('[data-evidence-file="4Hk1yFe1Kt1kI1YVMuLJLi"]')!.click());
    expect(document.querySelector('.orbit-image-preview-name')?.textContent?.trim()).toBe('Browser visual check · Mobile 375px · Annotated failing element');
    expect(document.querySelector('.orbit-image-preview-report-line')?.textContent).toBe('Horizontal overflow on policy box (+28px) in LandingPolicyCard.');
  });
});

describe('Inline live Landing Card in Coordinator chat (§11.3)', () => {
  const PROJECT_ID = 'proj-agent-first-1';
  const CANDIDATE_ID = 'cand-inline-1';

  const makeCandidate = (over: Partial<ProjectLandingCandidateDto> = {}): ProjectLandingCandidateDto => ({
    id: CANDIDATE_ID,
    projectId: PROJECT_ID,
    codebaseId: 'cb-1',
    landingId: 'land-1',
    landingSessionId: '4Hk1yFe1Kt1kI1YVMuLJLi',
    serialKey: 'repo#refs/heads/main',
    policyRevision: 3,
    upstreamRef: 'refs/heads/main',
    sourceTaskIds: ['t1', 't2', 't3', 't4'],
    sourceCommits: [],
    baseSha: '9a21d0c111111111111111111111111111111111',
    candidateCommitSha: '3f1c2a9111111111111111111111111111111111',
    candidateTreeSha: '5e5bfca111111111111111111111111111111111',
    candidateRef: 'refs/heads/orbit/candidate/cand-inline-1',
    currentJobId: 'job-shell-1',
    currentJobState: 'RUNNING',
    state: 'VERIFYING',
    failureCode: null,
    catchUpFromId: null,
    catchUpAttempt: 0,
    policySessionId: '4Hk1yFe1Kt1kI1YVMuLJLj',
    policyRetryCount: 0,
    gateVerdict: null,
    gateSummary: null,
    pullRequestId: null,
    pullRequest: null,
    landedSha: null,
    quiet: true,
    quietSeconds: 960,
    createdAt: '2026-12-08T02:00:00Z',
    settledAt: null,
    plan: {
      id: 'plan-inline-1',
      candidateId: CANDIDATE_ID,
      candidateCommitSha: '3f1c2a9111111111111111111111111111111111',
      candidateTreeSha: '5e5bfca111111111111111111111111111111111',
      riskLevel: 'LOW',
      rationale: '14 files in src/web/ & docs/. Static diff clean; skipped 75m Postgres suite.',
      staticDiffFindings: [],
      wikiSourcesUsed: [],
      explicitlySkipped: [{ checkName: 'Postgres suite', reason: 'No server or schema files changed.' }],
      requiresOwnerNote: null,
      createdAt: '2026-12-08T02:00:09Z',
      steps: [
        {
          id: 's1',
          planId: 'plan-inline-1',
          candidateId: CANDIDATE_ID,
          stageIndex: 0,
          kind: 'SHELL',
          name: 'Web typecheck & affected vitest',
          why: 'Verify web',
          spec: { kind: 'SHELL', id: 's1', name: 'Web typecheck & affected vitest', command: 'tsc --noEmit', why: 'Verify' },
          fromHardGuardrail: false,
          status: 'PASSED',
          integrationJobId: 'job-s1',
          verifierSessionId: null,
          verifierRetryCount: 0,
          reusedStepId: null,
          originalReceiptBaseSha: null,
          exitCode: 0,
          summary: null,
          evidenceFileIds: [],
          outputMovedAt: '2026-12-08T02:00:43Z',
          quiet: false,
          quietSeconds: null,
          startedAt: '2026-12-08T02:00:09Z',
          finishedAt: '2026-12-08T02:00:43Z',
        },
        {
          id: 's2',
          planId: 'plan-inline-1',
          candidateId: CANDIDATE_ID,
          stageIndex: 0,
          kind: 'SHELL',
          name: 'English copy check',
          why: 'Verify English copy',
          spec: { kind: 'SHELL', id: 's2', name: 'English copy check', command: 'vitest run copyLanguage.test.ts', why: 'Copy' },
          fromHardGuardrail: false,
          status: 'PASSED',
          integrationJobId: 'job-s2',
          verifierSessionId: null,
          verifierRetryCount: 0,
          reusedStepId: null,
          originalReceiptBaseSha: null,
          exitCode: 0,
          summary: null,
          evidenceFileIds: [],
          outputMovedAt: '2026-12-08T02:00:46Z',
          quiet: false,
          quietSeconds: null,
          startedAt: '2026-12-08T02:00:43Z',
          finishedAt: '2026-12-08T02:00:46Z',
        },
        {
          id: 's3',
          planId: 'plan-inline-1',
          candidateId: CANDIDATE_ID,
          stageIndex: 1,
          kind: 'AGENT_CHECK',
          name: 'Browser visual check · Settings & Start Card',
          why: 'Visual verification',
          spec: {
            kind: 'AGENT_CHECK',
            id: 's3',
            name: 'Browser visual check · Settings & Start Card',
            mode: 'BROWSER_VISUAL',
            instructions: 'Check layouts',
            expectedEvidence: '2 screenshots',
            why: 'Visual check',
          },
          fromHardGuardrail: false,
          status: 'RUNNING',
          integrationJobId: null,
          verifierSessionId: '4Hk1yFe1Kt1kI1YVMuLJLk',
          verifierRetryCount: 0,
          reusedStepId: null,
          originalReceiptBaseSha: null,
          exitCode: null,
          summary: null,
          evidenceFileIds: [],
          outputMovedAt: '2026-12-08T01:44:00Z',
          quiet: true,
          quietSeconds: 960,
          startedAt: '2026-12-08T02:00:47Z',
          finishedAt: null,
        },
      ],
    },
    ...over,
  });

  const submitEvents = (): RunEvent[] => [
    {
      seq: 1,
      type: 'tool_use',
      turnId: 't1',
      ts: '2026-12-08T02:00:00Z',
      payload: {
        id: 'tu-land-1',
        name: 'mcp__orbit__landing_submit_candidate',
        input: { projectId: PROJECT_ID, taskIds: ['t1', 't2', 't3', 't4'] },
      },
    },
    {
      seq: 2,
      type: 'tool_result',
      turnId: 't1',
      ts: '2026-12-08T02:00:01Z',
      payload: {
        toolUseId: 'tu-land-1',
        content: JSON.stringify({
          candidateId: CANDIDATE_ID,
          landingId: 'land-1',
          landingSessionId: '4Hk1yFe1Kt1kI1YVMuLJLi',
          upstreamRef: 'refs/heads/main',
          sourceTaskIds: ['t1', 't2', 't3', 't4'],
        }),
      },
    },
  ];

  async function flush(): Promise<void> {
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
  }

  /** The chat card is compact; its details open in a side panel (board landing-details-side-panel). */
  async function openDetails(card: HTMLElement): Promise<HTMLElement> {
    const details = [...card.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => (b.textContent ?? '').trim() === 'Details ›')!;
    await act(async () => { details.click(); });
    return document.body.querySelector<HTMLElement>('.landing-details-panel')!;
  }

  it('renders a compact card with the 5-stage strip and QUIET liveness, and the plan, rows and session links in its popup', async () => {
    vi.mocked(api).mockResolvedValue({ projectId: PROJECT_ID, candidates: [makeCandidate()] } as never);
    mount(submitEvents());
    await flush();

    const wrap = container.querySelector<HTMLElement>(`[data-inline-landing-card="${CANDIDATE_ID}"]`);
    expect(wrap).not.toBeNull();
    const text = wrap!.textContent ?? '';
    expect(text).toContain('landing_submit_candidate · 4 tasks');
    expect(text).not.toContain('Open Landings ›');
    expect(text).toContain('Prepare');
    expect(text).toContain('Plan');
    expect(text).toContain('Verify 2/3');
    expect(text).toContain('Judge');
    expect(text).toContain('Land');
    expect(text).toContain('Quiet · no output for 16m');
    expect(text).not.toContain('Web typecheck & affected vitest');

    const popup = await openDetails(wrap!);
    const detail = popup.textContent ?? '';
    expect(detail).toContain('POLICY AGENT');
    expect(detail).toContain('Transcript ›');
    expect(detail).toContain('Web typecheck & affected vitest');
    expect(detail).not.toContain('Log ›');
    expect(detail).toContain('Watch ›');
    const sessionLinks = [...popup.querySelectorAll('a')].map((link) => new URL(link.href).pathname);
    expect(sessionLinks).toContain('/sessions/4Hk1yFe1Kt1kI1YVMuLJLj');
    expect(sessionLinks).toContain('/sessions/4Hk1yFe1Kt1kI1YVMuLJLk');
  });

  it('keeps Merge into main on the compact card in AWAITING_OWNER, and the Turn 2 sign-off in its popup', async () => {
    const writes: Array<{ path: string; body?: unknown }> = [];
    const awaiting = makeCandidate({
      state: 'AWAITING_OWNER',
      quiet: false,
      quietSeconds: null,
      gateVerdict: 'PASS',
      gateSummary: 'Reviewed all 3 receipts on 5e5bfca; 2 visual screenshots confirmed clean.',
    });
    vi.mocked(api).mockImplementation((async (path: string, init?: { method?: string; body?: unknown }) => {
      if (init?.method === 'POST') {
        writes.push({ path, body: init.body });
        return { ...awaiting, state: 'LANDING' };
      }
      return { projectId: PROJECT_ID, candidates: [awaiting] };
    }) as never);

    mount(submitEvents());
    await flush();

    const wrap = container.querySelector<HTMLElement>(`[data-inline-landing-card="${CANDIDATE_ID}"]`)!;
    expect(wrap.textContent).toContain('Approve');
    expect(wrap.textContent).toContain('verified tree 5e5bfca');
    expect(wrap.textContent).not.toContain('POLICY AGENT · TURN 2 SIGN-OFF');
    const popup = await openDetails(wrap);
    expect(popup.querySelector('[data-policy-turn="2"]')?.textContent).toContain('Reviewed all 3 receipts');
    expect(popup.textContent).toContain('Verdict: PASS');

    const mergeBtn = [...wrap.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => (b.textContent ?? '').trim() === 'Merge into main')!;
    await act(async () => { mergeBtn.click(); });
    await flush();

    expect(writes).toEqual([
      {
        path: `/projects/${PROJECT_ID}/landings/${CANDIDATE_ID}/approve`,
        body: {
          candidateTreeSha: '5e5bfca111111111111111111111111111111111',
          policyRevision: 3,
        },
      },
    ]);
  });

  it('shows a settled LANDED receipt as one compact card, with the full receipt behind Details and no ledger link', async () => {
    const landed = makeCandidate({
      state: 'LANDED',
      quiet: false,
      quietSeconds: null,
      gateVerdict: 'PASS',
      gateSummary: 'All checks passed cleanly.',
      landedSha: '3f1c2a9111111111111111111111111111111111',
      settledAt: '2026-12-08T02:02:14Z',
    });
    vi.mocked(api).mockResolvedValue({ projectId: PROJECT_ID, candidates: [landed] } as never);
    mount(submitEvents());
    await flush();

    const card = container.querySelector<HTMLElement>(`[data-candidate-id="${CANDIDATE_ID}"]`)!;
    expect(card.getAttribute('data-collapsed')).toBe('true');
    expect(card.textContent).toContain('Landed into main · 3f1c2a9 · 4 tasks');
    expect(card.textContent).toContain('Policy Agent signed PASS');
    expect(card.textContent).not.toContain('Landings ›');

    const popup = await openDetails(card);
    expect(popup.textContent).toContain('verified tree 5e5bfca == landed tree 5e5bfca');
    expect(popup.querySelector('[data-policy-turn="2"]')?.textContent).toContain('All checks passed cleanly.');
  });
});
