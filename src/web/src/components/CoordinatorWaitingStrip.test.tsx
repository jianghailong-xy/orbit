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
import type { EngineChoice } from '../lib/sessionProviderChoices';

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

  it('lets the owner pick what the new coordinator runs on, since the failed one may be out of quota', async () => {
    const onStart = vi.fn();
    const brand = { from: '#000000', to: '#111111' };
    const engines = [
      { slug: 'codex', label: 'Codex', brand, providers: [], provider: { slug: 'codex', label: 'Codex' } },
    ] as unknown as EngineChoice[];
    act(() => {
      root.render(
        <MemoryRouter>
          <CoordinatorWaitingStrip mode="failed" entries={[]} now={NOW} onStartNewCoordinator={onStart} engines={engines} />
        </MemoryRouter>,
      );
    });
    const click = async (el: Element | null | undefined) => {
      if (!el) throw new Error('nothing to click');
      await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    };
    await click([...container.querySelectorAll('.coord-wait-btn')].find((b) => b.textContent === COORDINATOR_WAITING_COPY.startNewCoordinator));
    const picker = () => container.querySelector('.handoff-successor [role="combobox"]');
    expect(picker()?.textContent).toBe('Same as this one');
    await click(picker());
    const codex = [...document.querySelectorAll('[role="listbox"] [role="option"]')].find((o) => o.textContent === 'Codex')!;
    await act(async () => {
      codex.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', button: 0 }));
    });
    await click(codex);
    expect(picker()?.textContent).toBe('Codex');
    await click([...container.querySelectorAll('.coord-wait-btn')].find((b) => b.textContent === COORDINATOR_WAITING_COPY.replaceConfirmAction));
    expect(onStart).toHaveBeenCalledWith({ engine: 'codex', provider: 'codex' });
  });

  it('after a failure on its model, preselects nothing, greys that model with its reason and waits for a pick', async () => {
    const onStart = vi.fn();
    const brand = { from: '#000000', to: '#111111' };
    const engines = [
      { slug: 'codex', label: 'Codex', brand, providers: [], provider: { slug: 'codex', label: 'Codex' } },
    ] as unknown as EngineChoice[];
    act(() => {
      root.render(
        <MemoryRouter>
          <CoordinatorWaitingStrip
            mode="failed"
            entries={[]}
            now={NOW}
            onStartNewCoordinator={onStart}
            engines={engines}
            failedModel={{ engine: 'antigravity', provider: 'antigravity', reason: 'Quota used up' }}
          />
        </MemoryRouter>,
      );
    });
    const click = async (el: Element | null | undefined) => {
      if (!el) throw new Error('nothing to click');
      await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    };
    const button = (text: string) => [...container.querySelectorAll<HTMLButtonElement>('.coord-wait-btn')].find((b) => b.textContent === text);
    await click(button(COORDINATOR_WAITING_COPY.startNewCoordinator));
    const picker = () => container.querySelector('.handoff-successor [role="combobox"]');
    expect(picker()?.textContent).toBe('Pick a model…');
    expect(button(COORDINATOR_WAITING_COPY.replaceConfirmAction)?.disabled).toBe(true);

    await click(picker());
    const options = () => [...document.querySelectorAll('[role="listbox"] [role="option"]')];
    expect(options().map((o) => o.textContent)).toEqual(['Antigravity CLI (this one) · Quota used up', 'Codex']);
    expect(options()[0].getAttribute('aria-disabled')).toBe('true');
    const codex = options()[1];
    await act(async () => {
      codex.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', button: 0 }));
    });
    await click(codex);
    expect(picker()?.textContent).toBe('Codex');
    expect(button(COORDINATOR_WAITING_COPY.replaceConfirmAction)?.disabled).toBe(false);
    await click(button(COORDINATOR_WAITING_COPY.replaceConfirmAction));
    expect(onStart).toHaveBeenCalledWith({ engine: 'codex', provider: 'codex' });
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
