// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApprovalPanel } from './ApprovalPanel';
import type { ApprovalInfo } from '../api';

// The single-task create card always offers "Create it" as its one confirm action (never a separate
// "Create and start" button): auto-start is declared by the agent at creation time, and the card's
// forecast pill states whether the task starts automatically or needs a manual start.

const taskCreate = (forecast?: Record<string, number>, extra?: Record<string, unknown>): ApprovalInfo =>
  ({
    id: 'c1',
    sessionId: 's1',
    toolName: 'orbit_task_create',
    status: 'PENDING',
    createdAt: '2026-10-29T05:00:00Z',
    input: {
      title: 'Fix login redirect',
      completionCriterion: 'EVIDENCE_JUDGMENT',
      acceptsStartAfterCreate: true,
      ...extra,
      ...(forecast
        ? {
            preview: {
              taskCount: 1, startingNow: 0, blocked: 0, needsManualStart: 0, notDispatchable: 0,
              scheduled: 0, awaitingProjectStart: 0, ...forecast,
            },
          }
        : {}),
    },
  }) as ApprovalInfo;

const render = (a: ApprovalInfo) => renderToStaticMarkup(<ApprovalPanel approval={a} onDecide={() => {}} />);

const buttons = (a: ApprovalInfo): Array<[string, string]> => {
  const div = document.createElement('div');
  div.innerHTML = render(a);
  return [...div.querySelectorAll('button')].map((b) => [
    b.textContent!.replace('Enter', '').trim(),
    (b.className.match(/card-action--(\w+)/) ?? [])[1] ?? '',
  ]);
};

describe('Single-task create card actions', () => {
  it('always offers Create it alone without a Create and start button', () => {
    for (const card of [
      taskCreate({ needsManualStart: 1 }),
      taskCreate({ needsManualStart: 1 }, { autoRunWhenReady: false }),
      taskCreate({ startingNow: 1 }),
      taskCreate({ scheduled: 1 }),
      taskCreate({ blocked: 1 }),
      taskCreate({ notDispatchable: 1 }),
      taskCreate({ awaitingProjectStart: 1 }),
      taskCreate(),
    ]) {
      expect(render(card)).not.toContain('Create and start');
      expect(buttons(card)).toEqual([
        ['Create it', 'primary'],
        ['💬 Chat about this', 'secondary'],
      ]);
    }
  });

  describe('pressed', () => {
    let mounted: Root | null = null;
    let host: HTMLDivElement | null = null;

    beforeEach(() => {
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
      host = document.createElement('div');
      document.body.append(host);
      mounted = createRoot(host);
    });

    afterEach(async () => {
      const root = mounted;
      mounted = null;
      if (root) await act(async () => root.unmount());
      host?.remove();
      host = null;
    });

    const button = (label: string): HTMLButtonElement => {
      const found = [...host!.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(label));
      if (!found) throw new Error(`no "${label}" button on the card`);
      return found;
    };

    it('sends a plain allow on click and Enter', async () => {
      const onDecide = vi.fn();
      await act(async () => {
        mounted!.render(<ApprovalPanel approval={taskCreate({ needsManualStart: 1 })} onDecide={onDecide} active />);
      });

      expect(button('Create it').querySelector('.approval-kbd')?.textContent).toBe('Enter');
      await act(async () => button('Create it').click());
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      });
      expect(onDecide.mock.calls).toEqual([
        ['c1', 'allow'],
        ['c1', 'allow'],
      ]);
    });
  });
});
