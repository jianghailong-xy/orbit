// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectOpenItemRow } from '@orbit/shared';
import {
  COORDINATOR_WAITING_COPY,
  CoordinatorWaitingStrip,
  buildCoordinatorWaitingEntries,
} from './CoordinatorWaitingStrip';
import type { PendingDecisionRow } from './DecisionRail';

const NOW = Date.parse('2026-12-09T12:30:00Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const itemRow = (over: Partial<ProjectOpenItemRow>): ProjectOpenItemRow => ({
  itemId: 'item-1',
  kind: 'TASK_FAILED',
  title: 'Native window chrome parity',
  detailLine: '',
  assignee: 'COORDINATOR',
  assigneeReason: 'DEFAULT',
  waitingSince: ago(14),
  escalateAt: null,
  escalatedAt: null,
  handoverNote: null,
  taskId: '00000000-0000-7000-8000-000000000001',
  sessionId: null,
  promotionId: null,
  fuseEpisodeId: null,
  delivery: { state: 'QUEUED', sessionId: null, at: null },
  actions: [],
  requiredAction: '',
  handling: null,
  outcome: null,
  chat: null,
  ...over,
} as ProjectOpenItemRow);

const evidenceRow = (over: Partial<PendingDecisionRow>): PendingDecisionRow => ({
  taskId: '00000000-0000-7000-8000-000000000002',
  title: 'Stripe retry backfill',
  projectId: 'p1',
  criterion: null,
  evidenceRevision: '2',
  submittedAt: ago(9),
  ageSeconds: 9 * 60,
  claim: 'Backfill complete',
  gaps: [],
  citations: [],
  decidability: { decidable: true, refusal: null, requiredAction: null },
  independence: { independent: true, disqualification: null, requiredAction: null },
  ...over,
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
});

describe('CoordinatorWaitingStrip', () => {
  it('renders recovery actions for a failed coordinator even with zero waiting items', () => {
    const onResume = vi.fn();
    const onStart = vi.fn();
    act(() => {
      root.render(
        <MemoryRouter>
          <CoordinatorWaitingStrip
            mode="failed"
            entries={[]}
            now={NOW}
            onResumeCoordinator={onResume}
            onStartNewCoordinator={onStart}
          />
        </MemoryRouter>,
      );
    });
    expect(container.textContent).toContain('Coordinator failed');
    expect(container.textContent).toContain(COORDINATOR_WAITING_COPY.failedHint(0));
    expect(container.querySelector('button.coord-wait-head')).toBeNull();

    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('.coord-wait-btn'));
    expect(buttons.map((b) => b.textContent)).toEqual([
      COORDINATOR_WAITING_COPY.resumeCoordinator,
      COORDINATOR_WAITING_COPY.startNewCoordinator,
    ]);
    act(() => { buttons[0].click(); });
    expect(onResume).toHaveBeenCalledTimes(1);

    // Replacing a failed coordinator asks for inline confirmation first.
    act(() => { buttons[1].click(); });
    expect(onStart).not.toHaveBeenCalled();
    expect(container.textContent).toContain(COORDINATOR_WAITING_COPY.replaceConfirmText);
    const confirmButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('.coord-wait-btn'));
    expect(confirmButtons.map((b) => b.textContent)).toEqual([
      COORDINATOR_WAITING_COPY.replaceConfirmAction,
      COORDINATOR_WAITING_COPY.cancel,
    ]);
    act(() => { confirmButtons[0].click(); });
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('shows waiting exceptions expanded by default when the coordinator failed, collapsible via header', () => {
    const entries = buildCoordinatorWaitingEntries(
      [
        itemRow({ itemId: 'i1', kind: 'TASK_FAILED', title: 'Native window chrome parity', waitingSince: ago(14) }),
        itemRow({ itemId: 'i2', kind: 'INTEGRATION_CHECK_FAILED', title: 'Sidebar keyboard navigation', waitingSince: ago(6) }),
      ],
      [],
      NOW,
    );
    act(() => {
      root.render(
        <MemoryRouter>
          <CoordinatorWaitingStrip mode="failed" entries={entries} now={NOW} />
        </MemoryRouter>,
      );
    });

    expect(container.textContent).toContain('2 exceptions waiting for this coordinator');
    expect(container.textContent).toContain(COORDINATOR_WAITING_COPY.failedHint(2));
    expect(container.textContent).toContain('Task failed');
    expect(container.textContent).toContain('Native window chrome parity');
    expect(container.textContent).toContain('Check failed');
    expect(container.textContent).toContain('Sidebar keyboard navigation');

    const toggle = container.querySelector<HTMLButtonElement>('button.coord-wait-head')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    act(() => { toggle.click(); });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).not.toContain('Native window chrome parity');
  });

  it('shows paused notice, waiting items, Resume coordinator, and 1-click Start a new coordinator when ended', () => {
    const onResume = vi.fn();
    const onStart = vi.fn();
    const entries = buildCoordinatorWaitingEntries(
      [itemRow({ itemId: 'i1', kind: 'INTEGRATION_CONFLICT', title: 'Invoice webhook idempotency', waitingSince: ago(22) })],
      [evidenceRow({})],
      NOW,
    );
    act(() => {
      root.render(
        <MemoryRouter>
          <CoordinatorWaitingStrip
            mode="ended"
            entries={entries}
            now={NOW}
            onResumeCoordinator={onResume}
            onStartNewCoordinator={onStart}
          />
        </MemoryRouter>,
      );
    });

    expect(container.textContent).toContain('Project paused — coordinator ended · 2 items waiting');
    expect(container.textContent).toContain('Merge conflict');
    expect(container.textContent).toContain('Invoice webhook idempotency');
    expect(container.textContent).toContain('Evidence waiting');
    expect(container.textContent).toContain('Stripe retry backfill (rev 2)');

    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('.coord-wait-btn'));
    expect(buttons.map((b) => b.textContent)).toEqual([
      COORDINATOR_WAITING_COPY.resumeCoordinator,
      COORDINATOR_WAITING_COPY.startNewCoordinator,
    ]);
    act(() => { buttons[0].click(); });
    expect(onResume).toHaveBeenCalledTimes(1);
    act(() => { buttons[1].click(); });
    expect(onStart).toHaveBeenCalledTimes(1);
  });
});
