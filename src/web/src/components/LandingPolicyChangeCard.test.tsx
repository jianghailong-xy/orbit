// @vitest-environment jsdom
import { act, type JSX } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OwnerRequest } from '../lib/ownerRequests';
import { LANDING_POLICY_CHANGE_COPY as COPY } from '../lib/landingPolicy';
import { OwnerRequestResolved } from './OwnerRequestCard';
import { LandingPolicyChangeCard, LandingPolicyChangeFolded } from './LandingPolicyChangeCard';

/**
 * The LANDING_POLICY_CHANGE card's policy section (docs/mocks/landing-policy-diff, Codex's option): the summary line
 * and the changed clause marked, the exact proposed and previous texts behind the Changes / Proposed / Previous
 * switch, the proposed merge setting labelled as proposed, and the coordinator's reason after the change.
 */

vi.mock('../api', () => ({ api: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const PREVIOUS = 'Verify: (1) lint passes; (2) unit tests pass, excluding a.spec.ts; (3) e2e passes.';
const PROPOSED = 'Verify: (1) lint passes; (2) unit tests pass, excluding a.spec.ts, b.spec.ts; (3) e2e passes.';

function request(payload: Record<string, unknown>): OwnerRequest {
  return {
    id: 'req-lp',
    kind: 'LANDING_POLICY_CHANGE',
    state: 'PENDING',
    title: 'Update landing policy for “Demo”?',
    why: 'b.spec.ts already fails on main.',
    blocksTaskIds: [],
    ifUnanswered: null,
    options: null,
    recommendedOption: null,
    steps: null,
    secretSpec: null,
    secretGrant: null,
    verifyHint: null,
    payload: { projectId: 'p1', basePolicyRevision: 1, reason: 'b.spec.ts already fails on main.', ...payload },
    expiresAt: null,
    askedBySessionId: null,
    projectId: 'p1',
    resolvedAt: null,
    resolvedByUserId: null,
    resolvedBySessionId: null,
    resolutionNote: null,
    answer: null,
    createdAt: '2026-12-12T09:00:00.000Z',
  } as OwnerRequest;
}

let root: Root | null = null;
let host: HTMLElement;

async function mount(req: OwnerRequest, Card: (props: { request: OwnerRequest }) => JSX.Element = LandingPolicyChangeCard) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient();
  await act(async () => {
    root!.render(<QueryClientProvider client={qc}><Card request={req} /></QueryClientProvider>);
  });
}

const box = () => host.querySelector('.landing-policy-change-section');
async function pick(label: string) {
  const radio = [...host.querySelectorAll<HTMLElement>('[role="radio"]')].find((el) => el.textContent === label);
  if (!radio) throw new Error(`no view named ${label}`);
  await act(async () => { radio.click(); });
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
});

describe('LandingPolicyChangeCard policy section', () => {
  it('shows the summary and only the changed clause, marked, before the reason', async () => {
    await mount(request({ previousPolicyText: PREVIOUS, proposedPolicyText: PROPOSED, proposedAuthority: 'ASK_OWNER' }));
    expect(host.querySelector('.landing-policy-change-summary')?.textContent).toBe('1 insertion in clause (2)');
    expect(box()?.textContent).toBe('(2) unit tests pass, excluding a.spec.ts, b.spec.ts;');
    expect([...host.querySelectorAll('ins')].map((el) => el.textContent)).toEqual([', b.spec.ts']);
    expect(host.querySelectorAll('del')).toHaveLength(0);
    expect(host.textContent).toContain(`${COPY.PROPOSED_AUTHORITY}`);
    expect(host.textContent).not.toContain('Current policy');
    const text = host.textContent ?? '';
    expect(text.indexOf('1 insertion')).toBeLessThan(text.indexOf(COPY.REASON_LEAD));
  });

  it('switches to the exact proposed and previous texts, unmarked', async () => {
    await mount(request({ previousPolicyText: PREVIOUS, proposedPolicyText: PROPOSED }));
    await pick(COPY.VIEW_PROPOSED);
    expect(box()?.textContent).toBe(PROPOSED);
    expect(host.querySelectorAll('ins')).toHaveLength(0);
    await pick(COPY.VIEW_PREVIOUS);
    expect(box()?.textContent).toBe(PREVIOUS);
    await pick(COPY.VIEW_CHANGES);
    expect(host.querySelectorAll('ins')).toHaveLength(1);
  });

  it('shows the proposed text alone when no policy was sealed, or when only blanks changed', async () => {
    await mount(request({ previousPolicyText: '', proposedPolicyText: PROPOSED }));
    expect(host.textContent).toContain(COPY.PROPOSED_POLICY);
    expect(host.textContent).toContain(COPY.NO_PREVIOUS_POLICY);
    expect(host.querySelectorAll('[role="radio"]')).toHaveLength(0);
    act(() => root?.unmount());
    host.remove();
    await mount(request({ previousPolicyText: PROPOSED.replace(' (2)', '\n(2)'), proposedPolicyText: PROPOSED }));
    expect(host.textContent).toContain(COPY.TEXT_UNCHANGED);
    expect(host.querySelectorAll('[role="radio"]')).toHaveLength(0);
  });

  it('folds long Proposed / Previous texts and a long reason under Show more, never the Changes view', async () => {
    const tail = ' (4) docs build and the full Vitest suite pass with every check run as written.'.repeat(6);
    const why = 'The landing for this project has failed six times, never on a test result. '.repeat(5);
    await mount(request({ previousPolicyText: PREVIOUS + tail, proposedPolicyText: PROPOSED + tail, reason: why }));
    const folds = () => [...host.querySelectorAll<HTMLButtonElement>('.landing-policy-change-fold')];
    expect(host.querySelector('.landing-policy-change-text.is-folded')).toBeNull();
    expect(folds().map((b) => b.textContent)).toEqual([COPY.SHOW_MORE]);
    expect(host.querySelector('.landing-policy-change-reason-folded')).not.toBeNull();
    await act(async () => { folds()[0].click(); });
    expect(host.querySelector('.landing-policy-change-reason-folded')).toBeNull();
    expect(folds()[0].textContent).toBe(COPY.SHOW_LESS);
    await pick(COPY.VIEW_PROPOSED);
    expect(box()?.textContent).toBe(PROPOSED + tail);
    expect(host.querySelector('.landing-policy-change-text.is-folded')).not.toBeNull();
    await act(async () => { folds()[0].click(); });
    expect(host.querySelector('.landing-policy-change-text.is-folded')).toBeNull();
  });

  it('draws short texts whole, with no fold button', async () => {
    await mount(request({ previousPolicyText: PREVIOUS, proposedPolicyText: PROPOSED }));
    await pick(COPY.VIEW_PROPOSED);
    expect(host.querySelectorAll('.landing-policy-change-fold')).toHaveLength(0);
    expect(host.querySelector('.is-folded, .landing-policy-change-reason-folded')).toBeNull();
  });

  // The first is what the press leaves, the second what the conversation draws once the request is read back.
  it.each([['folded', LandingPolicyChangeFolded], ['resolved', OwnerRequestResolved]] as const)('an answered card (%s) still shows the change and the reason, once opened', async (_, Card) => {
    for (const state of ['DONE', 'DECLINED'] as const) {
      await mount({ ...request({ previousPolicyText: PREVIOUS, proposedPolicyText: PROPOSED }), state }, Card);
      expect(box()).toBeNull();
      const open = [...host.querySelectorAll('button')].find((b) => b.textContent === 'View details')!;
      await act(async () => { open.click(); });
      expect(box()?.textContent).toBe('(2) unit tests pass, excluding a.spec.ts, b.spec.ts;');
      expect(host.textContent).toContain('b.spec.ts already fails on main.');
      act(() => root?.unmount());
      host.remove();
    }
  });
});
