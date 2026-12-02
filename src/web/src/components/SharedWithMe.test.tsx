// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GuestSessionSummary } from '@orbit/shared';

/**
 * Shared with me, the sidebar's last group (docs/session-guests-design.md §4; boards
 * docs/mocks/share-links/10-session-guests-3 and 15-shared-with-me-tidy): the sessions GET /guest-sessions lists, one
 * line each (title and when, who shared it and how it stands in the tooltip and the row's name), opening it at
 * `/sessions/<id>` (board 11, D8) with the open one highlighted. The completed ones fold under one "N completed" line;
 * the head counts the open ones. Each row's menu opens it, copies its address, or leaves it after asking. No group at
 * all while nothing is shared with you.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  listGuestSessions: vi.fn(),
  leaveGuestSession: vi.fn(),
}));
vi.mock('../lib/clipboard', () => ({ copyText: vi.fn(async () => true) }));
const { leaveGuestSession, listGuestSessions } = await import('../api');
const { copyText } = await import('../lib/clipboard');
const { SharedWithMeGroup, guestSessionPath } = await import('./SharedWithMe');
const { encodeId } = await import('../lib/idCodec');

const RUNNING: GuestSessionSummary = {
  id: '0196f8a2-7c1e-7b3a-9d4e-5f6a7b8c9d0e', title: 'Retry budget for flaky pg specs', ownerName: 'Lin Wei',
  status: 'RUNNING', sessionState: 'RUNNING', lifecycleState: 'OPEN',
  addedAt: new Date(Date.now() - 3_600_000).toISOString(), lastTurnAt: new Date(Date.now() - 2 * 60_000).toISOString(),
};
const COMPLETED: GuestSessionSummary = {
  id: '0196f8a2-7c1e-7b3a-9d4e-5f6a7b8c9d0f', title: 'Android cold start trace', ownerName: 'Ravi Kumar',
  status: 'SUCCEEDED', sessionState: 'COMPLETED', lifecycleState: 'COMPLETED',
  addedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(), lastTurnAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
};

let container: HTMLDivElement;
let root: Root;
const onOpen = vi.fn();

async function mount(at = '/'): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[at]}>
          <SharedWithMeGroup onOpen={onOpen} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  for (let i = 0; i < 4; i += 1) await act(async () => new Promise((r) => setTimeout(r, 0)));
}

const settle = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => new Promise((r) => setTimeout(r, 0)));
};
const click = async (el: Element) => {
  await act(async () => (el as HTMLElement).click());
  await settle();
};
const text = (el: Element | null | undefined) => el?.textContent?.trim() ?? null;
const rowTitles = () => [...container.querySelectorAll('.tp-guest-session .tp-label')].map(text);
const fold = () => container.querySelector<HTMLElement>('.tp-shared-completed');
const rowNamed = (title: string) =>
  [...container.querySelectorAll<HTMLElement>('.tp-guest-session')].find((r) => text(r.querySelector('.tp-label')) === title)!;
const menuItem = (label: string) =>
  [...document.body.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].find((i) => text(i) === label)!;
const dialog = () => document.body.querySelector<HTMLElement>('[role="alertdialog"]');
const button = (label: string, within: ParentNode) =>
  [...within.querySelectorAll<HTMLElement>('button')].find((b) => text(b) === label)!;
async function openMenu(title: string): Promise<string[]> {
  await click(rowNamed(title).querySelector('.tp-workspace-more')!);
  return [...document.body.querySelectorAll('[role="menu"] [role="menuitem"]')].map((i) => text(i)!);
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.mocked(listGuestSessions).mockReset();
  vi.mocked(leaveGuestSession).mockReset();
  vi.mocked(copyText).mockClear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  onOpen.mockReset();
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await act(async () => root.unmount());
  container.remove();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

describe('Shared with me', () => {
  it('lists each shared session on one line: title and when, with who shared it and how it stands in its name', async () => {
    vi.mocked(listGuestSessions).mockResolvedValue({ sessions: [RUNNING, COMPLETED] });
    await mount();
    await click(fold()!);
    expect(container.querySelector('.tp-group-name')?.textContent).toBe('Shared with me');
    const rows = [...container.querySelectorAll<HTMLElement>('.tp-guest-session')].map((row) => ({
      title: text(row.querySelector('.tp-label')),
      when: text(row.querySelector('.tp-guest-session-time')),
      name: row.getAttribute('aria-label'),
      lines: row.querySelectorAll('.tp-guest-session-sub').length,
    }));
    expect(rows).toEqual([
      { title: 'Retry budget for flaky pg specs', when: '2m', name: 'Retry budget for flaky pg specs, Lin Wei · Running', lines: 0 },
      { title: 'Android cold start trace', when: '2d', name: 'Android cold start trace, Ravi Kumar · Completed', lines: 0 },
    ]);
  });

  it('folds the completed ones under one line, shut until pressed, and counts the open ones', async () => {
    const done2 = { ...COMPLETED, id: '0196f8a2-7c1e-7b3a-9d4e-5f6a7b8c9d10', title: 'Push time on cards' };
    vi.mocked(listGuestSessions).mockResolvedValue({ sessions: [COMPLETED, RUNNING, done2] });
    await mount();
    expect(container.querySelector('.tp-count')?.textContent).toBe('1');
    expect(rowTitles()).toEqual(['Retry budget for flaky pg specs']);
    expect(text(fold())).toBe('2 completed');
    expect(fold()!.getAttribute('aria-expanded')).toBe('false');
    await click(fold()!);
    expect(fold()!.getAttribute('aria-expanded')).toBe('true');
    expect(rowTitles()).toEqual(['Retry budget for flaky pg specs', 'Android cold start trace', 'Push time on cards']);
    await click(fold()!);
    expect(rowTitles()).toEqual(['Retry budget for flaky pg specs']);
  });

  it('keeps the group, counting none, when every shared session is completed', async () => {
    vi.mocked(listGuestSessions).mockResolvedValue({ sessions: [COMPLETED] });
    await mount();
    expect(container.querySelector('.tp-count')?.textContent).toBe('0');
    expect(rowTitles()).toEqual([]);
    expect(text(fold())).toBe('1 completed');
  });

  it('has no completed line while none is completed', async () => {
    vi.mocked(listGuestSessions).mockResolvedValue({ sessions: [RUNNING] });
    await mount();
    expect(fold()).toBeNull();
  });

  it("a row's menu opens it, copies its address, and leaves it", async () => {
    vi.mocked(listGuestSessions).mockResolvedValue({ sessions: [RUNNING] });
    await mount();
    expect(await openMenu(RUNNING.title)).toEqual(['Open', 'Copy link', 'Leave…']);
    expect(onOpen).not.toHaveBeenCalled();
    await click(menuItem('Open'));
    expect(onOpen.mock.calls).toEqual([[`/sessions/${encodeId(RUNNING.id)}`]]);
    await openMenu(RUNNING.title);
    await click(menuItem('Copy link'));
    expect(vi.mocked(copyText).mock.calls).toEqual([[`${window.location.origin}/sessions/${encodeId(RUNNING.id)}`]]);
  });

  it('leaves only after asking, then drops the row', async () => {
    vi.mocked(listGuestSessions).mockResolvedValueOnce({ sessions: [RUNNING, COMPLETED] }).mockResolvedValue({ sessions: [COMPLETED] });
    vi.mocked(leaveGuestSession).mockResolvedValue({ ok: true });
    await mount();
    await openMenu(RUNNING.title);
    await click(menuItem('Leave…'));
    const ask = dialog()!;
    expect(text(document.getElementById(ask.getAttribute('aria-labelledby') ?? ''))).toBe(`Leave “${RUNNING.title}”?`);
    expect(text(ask)).toContain('Lin Wei can invite you again.');
    await click(button('Cancel', ask));
    expect(leaveGuestSession).not.toHaveBeenCalled();
    await openMenu(RUNNING.title);
    await click(menuItem('Leave…'));
    await click(button('Leave', dialog()!));
    expect(vi.mocked(leaveGuestSession).mock.calls).toEqual([[RUNNING.id]]);
    expect(rowTitles()).toEqual([]);
    expect(text(fold())).toBe('1 completed');
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('leaving the session open now goes home', async () => {
    vi.mocked(listGuestSessions).mockResolvedValueOnce({ sessions: [RUNNING] }).mockResolvedValue({ sessions: [] });
    vi.mocked(leaveGuestSession).mockResolvedValue({ ok: true });
    await mount(`/sessions/${encodeId(RUNNING.id)}`);
    await openMenu(RUNNING.title);
    await click(menuItem('Leave…'));
    await click(button('Leave', dialog()!));
    expect(onOpen.mock.calls).toEqual([['/']]);
    expect(container.innerHTML).toBe('');
  });

  it('a failed leave keeps the row and says so in the dialog', async () => {
    vi.mocked(listGuestSessions).mockResolvedValue({ sessions: [RUNNING] });
    vi.mocked(leaveGuestSession).mockRejectedValue(new Error('session not shared with you'));
    await mount();
    await openMenu(RUNNING.title);
    await click(menuItem('Leave…'));
    await click(button('Leave', dialog()!));
    expect(text(dialog()!.querySelector('[role="alert"]'))).toBe('session not shared with you');
    expect(rowTitles()).toEqual([RUNNING.title]);
  });

  it('opens a shared session at its one address, by click or by Enter', async () => {
    vi.mocked(listGuestSessions).mockResolvedValue({ sessions: [RUNNING] });
    await mount();
    const row = container.querySelector<HTMLElement>('.tp-guest-session')!;
    expect(row.getAttribute('role')).toBe('link');
    await act(async () => row.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await act(async () => row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(onOpen.mock.calls).toEqual([[`/sessions/${encodeId(RUNNING.id)}`], [`/sessions/${encodeId(RUNNING.id)}`]]);
    expect(guestSessionPath(RUNNING.id)).toBe(`/sessions/${encodeId(RUNNING.id)}`);
  });

  it('highlights the row of the shared session open now, and only that one', async () => {
    vi.mocked(listGuestSessions).mockResolvedValue({ sessions: [RUNNING, COMPLETED] });
    await mount(`/sessions/${encodeId(RUNNING.id)}`);
    await click(fold()!);
    const rows = [...container.querySelectorAll<HTMLElement>('.tp-guest-session')];
    expect(rows.map((r) => r.classList.contains('active'))).toEqual([true, false]);
    expect(rows[0].getAttribute('aria-current')).toBe('page');
  });

  it('folds and unfolds from its head', async () => {
    vi.mocked(listGuestSessions).mockResolvedValue({ sessions: [RUNNING] });
    await mount();
    await act(async () => container.querySelector('.tp-group-head')!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(container.querySelector('.tp-guest-session')).toBeNull();
    await act(async () => container.querySelector('.tp-group-head')!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(container.querySelector('.tp-guest-session')).not.toBeNull();
  });

  it('is not there while nothing is shared with you', async () => {
    vi.mocked(listGuestSessions).mockResolvedValue({ sessions: [] });
    await mount();
    expect(container.innerHTML).toBe('');
    expect(vi.mocked(listGuestSessions)).toHaveBeenCalledTimes(1);
  });
});
