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
  it('renders nothing for a failed coordinator with zero waiting items', () => {
    act(() => {
      root.render(
        <MemoryRouter>
          <CoordinatorWaitingStrip mode="failed" entries={[]} now={NOW} />
        </MemoryRouter>,
      );
    });
    expect(container.firstChild).toBeNull();
  });

  it('shows waiting exceptions expanded by default when the coordinator failed, with no owner action buttons', () => {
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
    expect(container.querySelector('.coord-wait-btn')).toBeNull();

    // Collapsible via the header button.
    const toggle = container.querySelector<HTMLButtonElement>('.coord-wait-head')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    act(() => { toggle.click(); });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).not.toContain('Native window chrome parity');
  });

  it('shows paused notice, waiting exceptions + evidence, and Start a new coordinator when ended', () => {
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

    const startBtn = container.querySelector<HTMLButtonElement>('.coord-wait-btn')!;
    expect(startBtn.textContent).toBe(COORDINATOR_WAITING_COPY.startNewCoordinator);
    act(() => { startBtn.click(); });
    expect(onStart).toHaveBeenCalledTimes(1);
  });
});
