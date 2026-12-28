// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventSearchResponse } from '@orbit/shared';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));

const { api } = await import('../api');
const { SessionFind, openSessionFind } = await import('./SessionFind');

const SESSION_ID = '35InagWzO4pAsSJpbBEhS';

let container: HTMLDivElement;
let root: Root;

async function settle() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.mocked(api).mockReset();
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollBy = vi.fn();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

function Harness({
  loadOlder,
  openAround,
}: {
  loadOlder: () => Promise<boolean>;
  openAround: (target: string) => Promise<void>;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  return (
    <div>
      <div ref={scrollRef} className="workspace-sessions">
        <div data-seq="10">Earlier event</div>
        <div id="question-record-q1" data-timeline-marker="closed_question:q1">
          Ship dark mode first? — Answered
        </div>
        <div data-timeline-marker="project_ruling:r1">
          Keep offline exports self-contained
        </div>
        <div data-mode-change="seq-2">Permission mode changed to auto</div>
        <div id="promotion-receipt-p1" data-timeline-marker="promotion_receipt:p1">
          Merged into main
        </div>
      </div>
      <SessionFind
        sessionId={SESSION_ID}
        containerRef={scrollRef}
        loadOlder={loadOlder}
        hasOlder={() => true}
        oldestSeq={() => 10}
        openAround={openAround}
      />
    </div>
  );
}

describe('SessionFind timeline marker hits and ?around= jumps', () => {
  it('renders marker hits with kind labels and jumps via openAround(?around=) without paging loadOlder', async () => {
    const searchResponse: EventSearchResponse = {
      q: 'merged',
      total: 4,
      hits: [
        {
          seq: 10,
          type: 'marker',
          toolName: null,
          ts: '2026-12-22T01:04:00.000Z',
          snippet: 'Merged into main — a1b2c3d — MERGED',
          around: 'promotion_receipt:p1',
          markerId: 'promotion_receipt:p1',
          markerKind: 'promotion_receipt',
        },
        {
          seq: 10,
          type: 'marker',
          toolName: null,
          ts: '2026-12-22T01:03:00.000Z',
          snippet: 'Permission mode changed to auto — auto',
          around: 'permission_mode_change:2',
          markerId: 'permission_mode_change:2',
          markerKind: 'permission_mode_change',
        },
        {
          seq: 10,
          type: 'marker',
          toolName: null,
          ts: '2026-12-22T01:02:00.000Z',
          snippet: 'Keep offline exports self-contained — LIVE',
          around: 'project_ruling:r1',
          markerId: 'project_ruling:r1',
          markerKind: 'project_ruling',
        },
        {
          seq: 10,
          type: 'marker',
          toolName: null,
          ts: '2026-12-22T01:01:00.000Z',
          snippet: 'Ship dark mode first? — Answered',
          around: 'closed_question:q1',
          markerId: 'closed_question:q1',
          markerKind: 'closed_question',
        },
      ],
    };
    vi.mocked(api).mockResolvedValue(searchResponse as never);

    const loadOlder = vi.fn(async () => false);
    const openAround = vi.fn(async () => {});
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });

    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <Harness loadOlder={loadOlder} openAround={openAround} />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      openSessionFind();
    });
    await settle();

    const input = container.querySelector<HTMLInputElement>('.find-input')!;
    expect(input).toBeTruthy();
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setValue.call(input, 'merged');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 260));
    });
    await settle();

    expect(vi.mocked(api)).toHaveBeenCalledWith(
      `/sessions/${SESSION_ID}/events/search?q=merged&limit=200`,
    );

    const kinds = [...container.querySelectorAll('.find-row-kind')].map((el) => el.textContent);
    expect(kinds).toEqual(['Merge receipt', 'Mode change', 'Ruling', 'Question']);

    const rows = [...container.querySelectorAll<HTMLElement>('.find-row')];
    expect(rows).toHaveLength(4);
    expect(container.innerHTML).not.toContain('commitToken');

    await act(async () => {
      rows[0]!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    await settle();

    expect(openAround).toHaveBeenCalledWith('promotion_receipt:p1');
    expect(loadOlder).not.toHaveBeenCalled();

    const targetEl = container.querySelector<HTMLElement>('#promotion-receipt-p1')!;
    expect(targetEl.classList.contains('find-flash')).toBe(true);
  });

  it('continues to use loadOlder for ordinary run_event hits without around', async () => {
    const searchResponse: EventSearchResponse = {
      q: 'earlier',
      total: 1,
      hits: [
        {
          seq: 5,
          type: 'assistant',
          toolName: null,
          ts: '2026-12-22T01:00:00.000Z',
          snippet: 'Earlier reply text',
        },
      ],
    };
    vi.mocked(api).mockResolvedValue(searchResponse as never);

    const loadOlder = vi.fn(async () => false);
    const openAround = vi.fn(async () => {});
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });

    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <Harness loadOlder={loadOlder} openAround={openAround} />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      openSessionFind();
    });
    await settle();

    const input = container.querySelector<HTMLInputElement>('.find-input')!;
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setValue.call(input, 'earlier');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 260));
    });
    await settle();

    const row = container.querySelector<HTMLElement>('.find-row')!;
    await act(async () => {
      row.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(openAround).not.toHaveBeenCalled();
    expect(loadOlder).toHaveBeenCalledTimes(1);
  });
});
