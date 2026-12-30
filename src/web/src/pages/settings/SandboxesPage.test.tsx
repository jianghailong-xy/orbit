// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountBillingView, AccountSandboxPage, AccountSandboxView, SandboxKind, SandboxUsageView } from '@orbit/shared';
import payloads from '../../test/sandboxSettingsPayloads.json';
import billingStates from '../../test/billingStates.json';
import previewPayloads from '../../test/sandboxPreviewPayloads.json';
import androidPayloads from '../../test/sandboxAndroidPayloads.json';
import typeFilterPayloads from '../../test/sandboxTypeFilterPayloads.json';
import queuePayloads from '../../test/sandboxQueuePayloads.json';
import macosPayloads from '../../test/sandboxMacosPayloads.json';
import windowsPayloads from '../../test/sandboxWindowsPayloads.json';
import { chartNumber, coreHoursLine, dayLabel, groupRank, machineLabel, monthLabel } from '../../lib/sandboxRows';
import type { Me } from '../../lib/queries';

/**
 * Settings → Sandboxes over the answers of a real apiserver: `src/test/sandboxSettingsPayloads.json` is what
 * `GET /users/me`, `GET /sandboxes/account`, `GET /sandboxes/usage`, `GET /sandboxes/:id/history` and
 * `PATCH /users/me/preferences` answered for an account with six sandboxes the real lifecycle made (apiserver
 * managed-runners/sandbox-settings-wire.pg.spec.ts writes it and holds it to the server's shape): two running for two
 * sessions, one stopped by its TTL in the owner's terminal, one cancelled before it ran, one that failed before it ran, and one deleted by the
 * 30-day clock after a stop, a wake and a second stop.
 */
vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  api: vi.fn(),
  listAccountSandboxesPage: vi.fn(),
  sandboxUsage: vi.fn(),
  stopSandbox: vi.fn(),
  exposeSandbox: vi.fn(),
  unexposeSandbox: vi.fn(),
  grantPreview: vi.fn(),
}));
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
const { api, listAccountSandboxesPage, sandboxUsage, stopSandbox, exposeSandbox, unexposeSandbox } = await import('../../api');
const { SandboxesSettingsPage } = await import('./SandboxesPage');

const captured = payloads as unknown as {
  me: Me;
  sandboxes: AccountSandboxView[];
  usage: SandboxUsageView;
  turnedOff: Me;
  sandboxesStopping: AccountSandboxView[];
  sandboxesOff: AccountSandboxView[];
  usageOff: SandboxUsageView;
  turnedOn: Me;
  emptyUsage: SandboxUsageView;
};
const byPurpose = (rows: AccountSandboxView[], purpose: string) => rows.find((row) => row.purpose === purpose)!;
const live = byPurpose(captured.sandboxes, 'Run the apiserver pg specs for the canary fix');
const other = byPurpose(captured.sandboxes, 'Build the web client');
const kept = byPurpose(captured.sandboxes, 'Try the release build on Ubuntu 24.04');
const cancelled = byPurpose(captured.sandboxes, 'Load the fixture database');
const failed = byPurpose(captured.sandboxes, 'Verify the broken base image');
const purged = byPurpose(captured.sandboxes, 'Reproduce the flaky migration test on PostgreSQL 17');

let container: HTMLDivElement;
let root: Root;
/** The account as the server last answered it: a PATCH replaces it, as the page's own cache does. */
let me: Me;
const patches: unknown[] = [];

const settle = async () => {
  for (let i = 0; i < 5; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
const mount = async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <SandboxesSettingsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
};
/** A sandbox's row on this month's bill, and its row under All sandboxes. */
const billOf = (sandbox: AccountSandboxView) => container.querySelector<HTMLElement>(`.sandbox-bill-row[data-sandbox-id="${sandbox.id}"]`)!;
const rowOf = (sandbox: AccountSandboxView) => container.querySelector<HTMLElement>(`.sandbox-trouble-row[data-sandbox-id="${sandbox.id}"]`)!;
const text = (el: Element | null | undefined) => el?.textContent ?? '';
const button = (within: Element, label: string) => [...within.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label);
const click = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await settle();
};
const popup = () => document.body.querySelector<HTMLElement>('.orbit-popconfirm');
const fold = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('.sandbox-fold')].find((b) => text(b).includes(label));
const openAllSandboxes = () => click(fold('All sandboxes'));
/** The buttons a row offers, by their words (the hidden one that keeps the column straight has none). */
const offered = (row: Element) => [...row.querySelectorAll('button')].filter((b) => !b.hasAttribute('aria-hidden')).map((b) => b.getAttribute('aria-label') ?? text(b));
const theSwitch = () => container.querySelector<HTMLElement>('[role="switch"]')!;

/** Serves `GET /sandboxes/account/page` over a captured sandbox array the way the apiserver does. */
const mockAccountPages = (
  rows: AccountSandboxView[],
  opts?: { pageSize?: number; usage?: SandboxUsageView },
) => {
  const ordered = rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => groupRank(a.row) - groupRank(b.row) || a.index - b.index)
    .map(({ row }) => row);
  const usageRef = opts?.usage ?? captured.usage;
  const monthIds = new Map(usageRef.months.map((m) => [m.month, new Set(m.sandboxes.map((s) => s.sandboxId))]));
  vi.mocked(listAccountSandboxesPage).mockReset().mockImplementation(async (params): Promise<AccountSandboxPage> => {
    if (params?.month) {
      const ids = monthIds.get(params.month) ?? new Set<string>();
      return { items: ordered.filter((row) => ids.has(row.id)), nextCursor: null, total: ordered.length };
    }
    if (params?.scope === 'active') {
      return { items: ordered.filter((row) => groupRank(row) === 0), nextCursor: null, total: ordered.length };
    }
    const size = opts?.pageSize ?? params?.limit ?? 50;
    const offset = params?.cursor ? Number(params.cursor) : 0;
    const items = ordered.slice(offset, offset + size);
    const nextCursor = offset + size < ordered.length ? String(offset + size) : null;
    return { items, nextCursor, total: ordered.length };
  });
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // The popconfirm measures its anchor; jsdom has no ResizeObserver.
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.useFakeTimers({ toFake: ['Date'] });
  // The capture's own clock: times left and "this month" are read against it, not today's.
  vi.setSystemTime(new Date(captured.usage.asOf));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  me = captured.me;
  patches.length = 0;
  vi.mocked(api).mockReset().mockImplementation((async (path: string, init?: { method?: string; body?: { sandboxesEnabled?: boolean } }) => {
    if (path === '/users/me') return me;
    if (path === '/users/me/preferences' && init?.method === 'PATCH') {
      patches.push(init.body);
      if ('previewsEnabled' in (init.body ?? {})) {
        me = init.body?.previewsEnabled === false
          ? (previewPayloads.meOff as unknown as Me)
          : (previewPayloads.meOn as unknown as Me);
        return me;
      }
      me = init.body?.sandboxesEnabled === false ? captured.turnedOff : captured.turnedOn;
      return me;
    }
    throw new Error(`unexpected request ${path}`);
  }) as typeof api);
  mockAccountPages(captured.sandboxes);
  vi.mocked(sandboxUsage).mockReset().mockResolvedValue(captured.usage);
  vi.mocked(stopSandbox).mockReset().mockResolvedValue(captured.sandboxesStopping[0]);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const dec = captured.usage.months[0];
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

describe('Settings → Sandboxes: this month\'s usage', () => {
  it('leads with this month\'s core-hours and what is adding to it now', async () => {
    await mount();
    const hero = container.querySelector<HTMLElement>('.sandbox-hero')!;
    expect(hero.dataset.usageMonth).toBe(dec.month);
    expect(text(hero.querySelector('.sandbox-hero-label'))).toBe(`${monthLabel(dec.month)} so far`);
    expect(text(hero.querySelector('.sandbox-hero-figure'))).toBe('2core-hours');
    // Two run for two sessions, one core and two: three cores, three core-hours an hour.
    expect(text(hero.querySelector('.sandbox-hero-now'))).toContain('2 running now · 3 cores · adds 3 core-hours an hour');
    expect(text(hero.querySelector('.sandbox-hero-note'))).toBe(
      'A core-hour is one CPU core a sandbox asked for, for one hour it ran. Stopped sandboxes add nothing. Days and months in your time zone.',
    );
    expect([...container.querySelectorAll('.settings-section-title')].map(text)).not.toContain('By month');
  });

  it('lists only the sandboxes running or starting, each with its share of this month, the largest first', async () => {
    await mount();
    expect(text(billOf(live).closest('.settings-section')?.querySelector('.settings-section-title') ?? null)).toBe('Running and pending');
    const bill = [...container.querySelectorAll<HTMLElement>('.sandbox-bill-row')];
    expect(bill.map((row) => row.dataset.sandboxId)).toEqual(dec.sandboxes.map((share) => share.sandboxId));
    expect(bill.map((row) => text(row.querySelector('.sandbox-account-name')))).toEqual([live.purpose, other.purpose]);
    // This month's share, not the sandbox's total over all months.
    expect(bill.map((row) => text(row.querySelector('.sandbox-bill-hours')))).toEqual(['1.67 core-hours', '0.33 core-hours']);
    // Stopped, cancelled, failed and deleted ones are All sandboxes', and the month's total is the figure above, not a row here.
    for (const sandbox of [kept, cancelled, failed, purged]) expect(billOf(sandbox)).toBeNull();
    expect(container.querySelector('.sandbox-bill-total')).toBeNull();
  });

  it('says what each is doing and the session it works for, and offers Stop, which says it stops the core-hours', async () => {
    await mount();
    expect(text(billOf(live).querySelector('.sandbox-account-facts'))).toMatch(/^Linux · orbit-sandbox · Running · started \d{1,2}:\d{2} · \dh \d+m left · for Fix the flaky migration test$/);
    expect(billOf(live).querySelector('a')!.getAttribute('href')).toBe(`/sessions/${live.runsForSessionId}`);
    expect(offered(billOf(live))).toEqual(['Stop']);
    expect(offered(billOf(other))).toEqual(['Stop']);

    await click(button(billOf(live), 'Stop'));
    expect(text(popup())).toContain('It stops adding core-hours.');
    expect(text(popup())).toContain('Its disk is kept for 30 days');
    await click(button(popup()!, 'Stop'));
    expect(stopSandbox).toHaveBeenCalledWith(live.id);
    expect(vi.mocked(listAccountSandboxesPage).mock.calls.length).toBeGreaterThan(1);
  });

  it('leaves out a stopped sandbox with a share, and lists one still starting with none, after the running ones', async () => {
    const starting = { ...kept, state: 'STARTING' as const };
    mockAccountPages(captured.sandboxes.map((row) => (row.id === kept.id ? starting : row)));
    vi.mocked(sandboxUsage).mockResolvedValue({
      ...captured.usage,
      months: [{ ...dec, sandboxes: [...dec.sandboxes, { sandboxId: failed.id, coreHours: 5 }] }, ...captured.usage.months.slice(1)],
    });
    await mount();
    const bill = [...container.querySelectorAll<HTMLElement>('.sandbox-bill-row')];
    expect(bill.map((row) => row.dataset.sandboxId)).toEqual([...dec.sandboxes.map((share) => share.sandboxId), kept.id]);
    expect(text(billOf(kept).querySelector('.sandbox-bill-hours'))).toBe(coreHoursLine(0));
    // No share yet, no bar: the track is empty.
    expect(billOf(kept).querySelector<HTMLElement>('.sandbox-share > span')!.style.width).toBe('0%');
    expect(billOf(failed)).toBeNull();
  });

  it('says so when nothing is running or starting', async () => {
    mockAccountPages([kept, cancelled, failed, purged]);
    await mount();
    expect(container.querySelector('.sandbox-bill-row')).toBeNull();
    expect(text(container.querySelector('.settings-empty'))).toBe('No sandbox is running or starting.');
  });

  it('draws this month by day: a slot for every day, today the lighter step, the days adding up to the month', async () => {
    await mount();
    const days = captured.usage.days;
    const today = new Date(captured.usage.asOf).getDate();
    expect(days.length).toBeGreaterThan(0);
    expect(days.every((d) => d.day.startsWith(dec.month))).toBe(true);
    expect(days.reduce((sum, d) => sum + d.coreHours, 0)).toBeCloseTo(dec.coreHours, 2);

    const chart = container.querySelector<HTMLElement>('.sandbox-hero .sandbox-chart')!;
    expect(chart.getAttribute('aria-label')).toBe(`Core-hours by day, ${monthLabel(dec.month)}`);
    const slots = [...chart.querySelectorAll<HTMLElement>('.sandbox-chart-plot > .sandbox-chart-slot')];
    expect(slots).toHaveLength(31);
    // Every day up to today names its value; the days still to come are empty and take no focus.
    slots.forEach((slot, index) => {
      const n = index + 1;
      const usage = days.find((d) => Number(d.day.slice(8)) === n);
      if (n > today) {
        expect(slot.hasAttribute('data-future')).toBe(true);
        expect(slot.getAttribute('tabindex')).toBeNull();
        return;
      }
      const sandboxes = usage ? ` · ${usage.sandboxes} sandbox${usage.sandboxes === 1 ? '' : 'es'}` : '';
      expect(slot.getAttribute('aria-label')).toBe(`${dayLabel(dec.month, n)}${n === today ? ', so far' : ''}${sandboxes}: ${coreHoursLine(usage?.coreHours ?? 0)}`);
      expect(Boolean(slot.querySelector('.sandbox-chart-col'))).toBe(Boolean(usage && usage.coreHours > 0));
    });
    const lighter = [...chart.querySelectorAll<HTMLElement>('.sandbox-chart-col[data-now]')];
    expect(lighter.every((col) => col.parentElement === slots[today - 1])).toBe(true);
    // Only the busiest day and today print a value.
    const busiest = [...days].sort((a, b) => b.coreHours - a.coreHours)[0];
    const printed = new Set([chartNumber(busiest.coreHours), ...days.filter((d) => Number(d.day.slice(8)) === today).map((d) => chartNumber(d.coreHours))]);
    expect(new Set([...chart.querySelectorAll('.sandbox-chart-value')].map(text))).toEqual(printed);
    expect(text(chart.querySelector('.sandbox-chart-axis span[data-now]'))).toBe('Today');
  });

  it('gives each sandbox on the bill a bar of its share against the largest', async () => {
    await mount();
    const largest = Math.max(...dec.sandboxes.map((share) => share.coreHours));
    for (const share of dec.sandboxes) {
      const bar = container.querySelector<HTMLElement>(`.sandbox-bill-row[data-sandbox-id="${share.sandboxId}"] .sandbox-share > span`)!;
      expect(parseFloat(bar.style.width)).toBeCloseTo((share.coreHours / largest) * 100, 3);
    }
  });

  it('switches to earlier months (including empty past months) via prev/next buttons without a By month section', async () => {
    vi.mocked(sandboxUsage).mockResolvedValue({
      ...captured.usage,
      months: captured.usage.months.map((m) =>
        m.month === '2026-11'
          ? { ...m, days: [{ day: '2026-11-30', coreHours: 1.5, sandboxes: 1 }] }
          : m.month === '2026-10'
            ? { ...m, days: [{ day: '2026-10-15', coreHours: 2.5, sandboxes: 1 }] }
            : m,
      ),
    });
    await mount();
    const prevBtn = () => container.querySelector<HTMLButtonElement>('button[aria-label="Previous month"]')!;
    const nextBtn = () => container.querySelector<HTMLButtonElement>('button[aria-label="Next month"]')!;
    const hero = () => container.querySelector<HTMLElement>('.sandbox-hero')!;

    expect(nextBtn().disabled).toBe(true);
    expect(container.querySelector('.sandbox-month-chart')).toBeNull();

    // Go back one month to November 2026
    await click(prevBtn());
    expect(hero().dataset.usageMonth).toBe('2026-11');
    expect(text(hero().querySelector('.sandbox-hero-label'))).toBe('November 2026');
    expect(text(hero().querySelector('.sandbox-hero-figure'))).toBe('1.5core-hours');
    expect(hero().querySelector('.sandbox-hero-now')).toBeNull();
    expect(nextBtn().disabled).toBe(false);
    // Past month renders all 30 days with no Today/future markers and shows Nov 30 bar
    const novSlots = [...hero().querySelectorAll<HTMLElement>('.sandbox-chart-plot > .sandbox-chart-slot')];
    expect(novSlots).toHaveLength(30);
    expect(novSlots.every((s) => !s.hasAttribute('data-future'))).toBe(true);
    expect(hero().querySelector('.sandbox-chart-axis span[data-now]')).toBeNull();
    expect(novSlots[29].querySelector('.sandbox-chart-col')).toBeTruthy();

    // Go back two more months (Oct 2026 -> Sep 2026, which has 0 usage)
    await click(prevBtn());
    expect(hero().dataset.usageMonth).toBe('2026-10');
    expect(text(hero().querySelector('.sandbox-hero-figure'))).toBe('2.5core-hours');

    await click(prevBtn());
    expect(hero().dataset.usageMonth).toBe('2026-09');
    expect(text(hero().querySelector('.sandbox-hero-label'))).toBe('September 2026');
    expect(text(hero().querySelector('.sandbox-hero-figure'))).toBe('0core-hours');
    expect(hero().querySelectorAll('.sandbox-chart-col')).toHaveLength(0);

    // Return forward to current month
    await click(nextBtn());
    await click(nextBtn());
    await click(nextBtn());
    expect(hero().dataset.usageMonth).toBe(dec.month);
    expect(text(hero().querySelector('.sandbox-hero-label'))).toBe(`${monthLabel(dec.month)} so far`);
    expect(nextBtn().disabled).toBe(true);
  });

  it('shows the month at zero, nothing running and no sandbox, for an account that has used none', async () => {
    mockAccountPages([], { usage: captured.emptyUsage });
    vi.mocked(sandboxUsage).mockResolvedValue(captured.emptyUsage);
    await mount();
    expect(text(container.querySelector('.sandbox-hero-figure'))).toBe('0core-hours');
    expect(text(container.querySelector('.sandbox-hero-now'))).toBe('Nothing running now');
    expect(container.querySelector('.sandbox-month-row')).toBeNull();
    expect([...container.querySelectorAll('.settings-empty')].map(text)).toEqual([
      'No sandbox is running or starting.',
      'No sandbox yet. An agent creates one when a check needs it.',
    ]);
  });
});

describe('Settings → Sandboxes: All sandboxes', () => {
  it('is folded until opened, then lists every sandbox: running first, then the ended ones by date', async () => {
    await mount();
    expect(text(fold('All sandboxes'))).toBe('All sandboxes6');
    expect(text(fold('All sandboxes')!.closest('.settings-section')?.querySelector('.settings-section-title') ?? null)).toBe('History');
    expect(container.querySelector('.sandbox-trouble-row')).toBeNull();
    await openAllSandboxes();
    expect([...container.querySelectorAll('.sandbox-trouble-row .sandbox-account-name')].map(text)).toEqual([
      other.purpose,
      live.purpose,
      cancelled.purpose,
      failed.purpose,
      kept.purpose,
      purged.purpose,
    ]);
  });

  it('says each one\'s state with its reason and its image in the short form, and its size in a strip under them', async () => {
    await mount();
    await openAllSandboxes();
    const facts = (sandbox: AccountSandboxView) => text(rowOf(sandbox).querySelector('.sandbox-account-facts'));
    expect(facts(live)).toMatch(/^Linux · orbit-sandbox · Running · \dh \d+m left$/);
    expect(facts(other)).toMatch(/^Linux · web-builder:2 · /);
    expect(facts(cancelled)).toBe(`${machineLabel(cancelled)} · Cancelled: stopped by an agent`);
    expect(rowOf(cancelled).querySelector('.sandbox-account-failure')).toBeNull();
    expect(facts(kept)).toBe(`${machineLabel(kept)} · Stopped: its time ran out · Disk kept until ${day(kept.purgeAt!)}`);
    expect(facts(failed)).toBe(`${machineLabel(failed)} · Failed: the unpack Pod ended (exit 1, Error). The sandbox's disk is 10 GiB`);
    expect(text(rowOf(failed).querySelector('.sandbox-account-failure'))).toBe("Failed: the unpack Pod ended (exit 1, Error). The sandbox's disk is 10 GiB");
    expect(facts(purged)).toBe(`Linux · postgres:17 · Deleted on ${day(purged.purgedAt!)}: 30 days after its last stop`);

    // The strip under the first line (docs/mocks/sandbox-run-start-native/history-rows.png): what it asked for, and its disk.
    const meter = (sandbox: AccountSandboxView, resource: string) =>
      text(rowOf(sandbox).querySelector(`.sandbox-history-meters [data-resource="${resource}"]`));
    expect([meter(live, 'cpu'), meter(live, 'memory'), meter(live, 'disk')]).toEqual(['CPU2 cores', 'Memory8 GB', 'Disk1.2 / 20 GB']);
    expect(rowOf(live).querySelector<HTMLElement>('.sandbox-history-meters .sandbox-meter-fill')!.style.width).toBe('6%');
    expect(meter(cancelled, 'disk')).toBe('Disk10 GB');
    expect(meter(purged, 'disk')).toBe('Disk10 GB');
    expect(rowOf(purged).querySelector('.sandbox-history-meters .sandbox-meter-fill')).toBeNull();
  });

  it('shows each sandbox\'s total core-hours across all runs, with no History button or row menu', async () => {
    // Give `live` a higher all-time total than its share of this month, to verify All sandboxes reads usage.sandboxes.
    vi.mocked(sandboxUsage).mockResolvedValue({
      ...captured.usage,
      sandboxes: captured.usage.sandboxes.map((entry) => (entry.sandboxId === live.id ? { ...entry, coreHours: 4.25 } : entry)),
    });
    await mount();
    await openAllSandboxes();
    const hours = (sandbox: AccountSandboxView) => text(rowOf(sandbox).querySelector('.sandbox-bill-hours'));
    expect(hours(other)).toBe('0.33 core-hours');
    expect(hours(live)).toBe('4.25 core-hours');
    expect(hours(cancelled)).toBe('0 core-hours');
    expect(hours(kept)).toBe('1.5 core-hours');
    expect(hours(failed)).toBe('0 core-hours');
    expect(hours(purged)).toBe('2.5 core-hours');
    for (const sandbox of captured.sandboxes) {
      expect(offered(rowOf(sandbox))).toEqual([]);
      expect(rowOf(sandbox).querySelector('.sandbox-history')).toBeNull();
    }
  });

  it('loads History lazily on open and paginates with Show more until the last page', async () => {
    mockAccountPages(captured.sandboxes, { pageSize: 2 });
    await mount();
    // Before expanding All sandboxes, only the active-scope poll has run.
    expect(vi.mocked(listAccountSandboxesPage).mock.calls).toEqual([[{ scope: 'active' }]]);
    expect(text(fold('All sandboxes'))).toBe('All sandboxes6');

    await openAllSandboxes();
    expect(vi.mocked(listAccountSandboxesPage)).toHaveBeenCalledWith({ cursor: null, limit: 50 });
    expect([...container.querySelectorAll('.sandbox-trouble-row .sandbox-account-name')].map(text)).toEqual([
      other.purpose,
      live.purpose,
    ]);
    expect(text(container.querySelector('.sandbox-history-more-count'))).toBe('Showing 2 of 6');

    await click(button(container, 'Show more'));
    expect(vi.mocked(listAccountSandboxesPage)).toHaveBeenCalledWith({ cursor: '2', limit: 50 });
    expect([...container.querySelectorAll('.sandbox-trouble-row .sandbox-account-name')].map(text)).toEqual([
      other.purpose,
      live.purpose,
      cancelled.purpose,
      failed.purpose,
    ]);
    expect(text(container.querySelector('.sandbox-history-more-count'))).toBe('Showing 4 of 6');

    await click(button(container, 'Show more'));
    expect(vi.mocked(listAccountSandboxesPage)).toHaveBeenCalledWith({ cursor: '4', limit: 50 });
    expect([...container.querySelectorAll('.sandbox-trouble-row .sandbox-account-name')].map(text)).toEqual([
      other.purpose,
      live.purpose,
      cancelled.purpose,
      failed.purpose,
      kept.purpose,
      purged.purpose,
    ]);
    expect(container.querySelector('.sandbox-history-more')).toBeNull();
  });

  it('prefers per-row coreHours returned on the page when present', async () => {
    mockAccountPages(captured.sandboxes.map((row) => (row.id === kept.id ? { ...row, coreHours: 9.75 } : row)));
    await mount();
    await openAllSandboxes();
    expect(text(rowOf(kept).querySelector('.sandbox-bill-hours'))).toBe('9.75 core-hours');
  });

  it('loads the next page automatically when the footer sentinel intersects while scrolling', async () => {
    const observers: Array<{
      cb: IntersectionObserverCallback;
      options: IntersectionObserverInit | undefined;
      observed: Element[];
      disconnected: boolean;
    }> = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        entry: (typeof observers)[number];
        constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) {
          this.entry = { cb, options, observed: [], disconnected: false };
          observers.push(this.entry);
        }
        observe(el: Element) {
          this.entry.observed.push(el);
        }
        unobserve() {}
        disconnect() {
          this.entry.disconnected = true;
        }
      },
    );
    mockAccountPages(captured.sandboxes, { pageSize: 2 });
    await mount();
    await openAllSandboxes();
    expect(observers).toHaveLength(1);
    expect(observers[0].options?.rootMargin).toBe('400px');
    expect(observers[0].observed).toEqual([container.querySelector('.sandbox-history-more')]);

    // First intersection loads page 2 (rows 3-4) and re-arms a fresh observer.
    await act(async () => {
      observers[0].cb([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
    await settle();
    expect(observers[0].disconnected).toBe(true);
    expect(container.querySelectorAll('.sandbox-trouble-row')).toHaveLength(4);
    expect(observers).toHaveLength(2);

    // Second intersection loads the final page (rows 5-6) and tears down the observer.
    await act(async () => {
      observers[1].cb([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
    await settle();
    expect(observers[1].disconnected).toBe(true);
    expect(container.querySelectorAll('.sandbox-trouble-row')).toHaveLength(6);
    expect(container.querySelector('.sandbox-history-more')).toBeNull();
  });
});

describe('Settings → Sandboxes: the account\'s switch', () => {
  it('is on for an account that never wrote it, and leads the page as Enable sandboxes', async () => {
    // A server that names no types: where it does, their section comes first.
    vi.mocked(sandboxUsage).mockResolvedValue({ ...captured.usage, kinds: undefined });
    await mount();
    expect('sandboxesEnabled' in (captured.me.preferences ?? {})).toBe(false);
    expect(theSwitch().getAttribute('aria-checked')).toBe('true');
    expect(theSwitch().getAttribute('aria-label')).toBe('Enable sandboxes');
    const row = container.querySelector<HTMLElement>('[data-setting-anchor="sandboxesEnabled"]')!;
    expect(text(row.querySelector('.settings-row-title'))).toBe('Enable sandboxes');
    // First under the page's heading, before this month's usage, in no section of its own.
    const page = container.querySelector('.sandboxes-page')!;
    expect(page.children[1].contains(row)).toBe(true);
    expect(row.closest('.settings-section')).toBeNull();
    expect([...container.querySelectorAll('.settings-section-title')].map(text)).not.toContain('Access');
    expect(text(container.querySelector('[data-setting-anchor="sandboxesEnabled"] .settings-row-description'))).toBe(
      'Agents can create Orbit Cloud sandboxes and wake stopped Linux sandboxes for this account. Turning this off stops every running sandbox. Linux disks are kept for 30 days. Android devices are discarded. Windows and macOS sandboxes are discarded with their files and installed programs.',
    );
  });

  it('asks before turning off, naming how many running sandboxes will stop, and Cancel changes nothing', async () => {
    await mount();
    await click(theSwitch());
    expect(patches).toEqual([]);
    expect(text(popup()!.querySelector('.orbit-popconfirm-title'))).toBe('Turn sandboxes off?');
    expect(text(popup()!.querySelector('.orbit-popconfirm-description'))).toBe(
      '2 running sandboxes will stop. Each keeps its disk for 30 days. Agents cannot create or wake a sandbox until you turn this on again.',
    );
    await click(button(popup()!, 'Cancel'));
    expect(patches).toEqual([]);
    expect(theSwitch().getAttribute('aria-checked')).toBe('true');
  });

  it('turns off on Turn off: the setting is saved, and the list reads the stops with their reason', async () => {
    await mount();
    await click(theSwitch());
    mockAccountPages(captured.sandboxesOff, { usage: captured.usageOff });
    vi.mocked(sandboxUsage).mockResolvedValue(captured.usageOff);
    await click(button(popup()!, 'Turn off'));
    expect(patches).toEqual([{ sandboxesEnabled: false }]);
    expect(theSwitch().getAttribute('aria-checked')).toBe('false');
    expect(popup()).toBeNull();
    // They leave Running and pending; All sandboxes says why they stopped.
    expect(text(container.querySelector('.sandbox-hero-now'))).toContain('Nothing running now');
    for (const sandbox of [live, other]) expect(billOf(sandbox)).toBeNull();
    await openAllSandboxes();
    for (const sandbox of [live, other]) {
      expect(text(rowOf(sandbox).querySelector('.sandbox-account-facts'))).toMatch(/^Linux · \S+ · Stopped: turned off in Settings · Disk kept until /);
      expect(offered(rowOf(sandbox))).toEqual([]);
    }
    // One stopped earlier keeps its own reason.
    expect(text(rowOf(kept).querySelector('.sandbox-account-facts'))).toMatch(/^Linux · \S+ · Stopped: its time ran out · /);
  });

  it('shows a sandbox on its way down as Stopping until the list reads it stopped', async () => {
    mockAccountPages(captured.sandboxesStopping);
    await mount();
    expect(text(billOf(live).querySelector('.sandbox-account-facts'))).toBe('Linux · orbit-sandbox · Stopping · for Fix the flaky migration test');
    expect(button(billOf(live), 'Stop')).toBeUndefined();
    expect(text(container.querySelector('.sandbox-hero-now'))).toContain('Nothing running now');
  });

  it('turns on without asking, and says nothing will stop when none runs', async () => {
    me = captured.turnedOff;
    mockAccountPages(captured.sandboxesOff, { usage: captured.usageOff });
    await mount();
    expect(theSwitch().getAttribute('aria-checked')).toBe('false');
    await click(theSwitch());
    expect(popup()).toBeNull();
    expect(patches).toEqual([{ sandboxesEnabled: true }]);
    expect(theSwitch().getAttribute('aria-checked')).toBe('true');
    // Turning it on woke nothing: the list is as it was, and turning it off again has nothing to stop.
    await openAllSandboxes();
    expect(text(rowOf(live).querySelector('.sandbox-account-facts'))).toMatch(/^Linux · \S+ · Stopped: turned off in Settings · /);
    await click(theSwitch());
    expect(text(popup()!.querySelector('.orbit-popconfirm-description'))).toBe(
      'No sandbox is running. Agents cannot create or wake a sandbox until you turn this on again.',
    );
  });
});

/**
 * Queued sandboxes in Settings → Sandboxes (docs/sandbox-design.md §16.8), over `src/test/sandboxQueuePayloads.json`:
 * what a real apiserver answered for sandboxes its lifecycle queued (apiserver
 * managed-runners/sandbox-queue-wire.pg.spec.ts). A wake (it ran earlier, so it has a share of this month) and a create
 * wait; then the create is stopped and a smaller sandbox runs beside the waiting wake.
 */
describe('Settings → Sandboxes: sandboxes waiting for room', () => {
  const queue = queuePayloads as unknown as {
    accountQueued: AccountSandboxView[];
    usageQueued: SandboxUsageView;
    accountRunningAndQueued: AccountSandboxView[];
    usageRunningAndQueued: SandboxUsageView;
  };
  const wake = byPurpose(queue.accountQueued, 'Run the apiserver pg specs for the canary fix');
  const create = byPurpose(queue.accountQueued, 'Build the web client');
  const small = byPurpose(queue.accountRunningAndQueued, 'Try the release build on Ubuntu 24.04');
  const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const serve = (rows: AccountSandboxView[], usage: SandboxUsageView) => {
    vi.setSystemTime(new Date(usage.asOf));
    mockAccountPages(rows, { usage });
    vi.mocked(sandboxUsage).mockResolvedValue(usage);
  };

  beforeEach(() => serve(queue.accountQueued, queue.usageQueued));

  it('adds nothing to the figure and counts none as running; the line ends with how many wait', async () => {
    await mount();
    expect(text(container.querySelector('.sandbox-hero-now > span'))).toBe('Nothing running now · 2 waiting for room');
    expect(container.querySelector('.sandbox-hero-now .sandbox-state-mark')).toBeNull();
    act(() => root.unmount());
    root = createRoot(container);
    serve(queue.accountRunningAndQueued, queue.usageRunningAndQueued);
    await mount();
    expect(text(container.querySelector('.sandbox-hero-now > span'))).toBe(
      '1 running now · 0.5 cores · adds 0.5 core-hours an hour · 1 waiting for room',
    );
  });

  it('lists every waiting one under Running and pending, with or without a share, as "Queued · position N", with no Stop', async () => {
    expect(queue.usageQueued.months[0].sandboxes.map((share) => share.sandboxId)).not.toContain(create.id);
    await mount();
    expect(text(billOf(wake).querySelector('.sandbox-account-facts'))).toBe('Linux · postgres:17 · Queued · position 2 · for Fix the flaky migration test');
    expect(offered(billOf(wake))).toEqual([]);
    expect(text(billOf(create).querySelector('.sandbox-bill-hours'))).toBe('0 core-hours');
    expect(offered(billOf(create))).toEqual([]);
    act(() => root.unmount());
    root = createRoot(container);
    serve(queue.accountRunningAndQueued, queue.usageRunningAndQueued);
    await mount();
    expect([...container.querySelectorAll<HTMLElement>('.sandbox-bill-row')].map((row) => row.dataset.sandboxId)).toEqual([small.id, wake.id]);
  });

  it('under All sandboxes: ordered with those on their way, waiting since when and never until, with total core-hours and no row menu', async () => {
    await mount();
    await openAllSandboxes();
    const order = [...container.querySelectorAll<HTMLElement>('.sandbox-trouble-row')].map((row) => row.dataset.sandboxState);
    expect(order).toEqual(['QUEUED', 'QUEUED', 'CANCELLED', 'FAILED', 'FAILED']);
    for (const sandbox of [wake, create]) {
      expect(text(rowOf(sandbox).querySelector('.sandbox-account-facts'))).toBe(
        `${machineLabel(sandbox)} · Queued: waiting for room since ${hhmm(sandbox.queuedAt!)}`,
      );
      expect(offered(rowOf(sandbox))).toEqual([]);
    }
    expect(text(rowOf(wake).querySelector('.sandbox-bill-hours'))).toBe('0.5 core-hours');
    expect(text(rowOf(create).querySelector('.sandbox-bill-hours'))).toBe('0 core-hours');
  });

  it('counts a waiting one among those turning the switch off will stop', async () => {
    serve(queue.accountRunningAndQueued, queue.usageRunningAndQueued);
    await mount();
    await click(theSwitch());
    expect(text(popup()!.querySelector('.orbit-popconfirm-description'))).toMatch(/^2 running sandboxes will stop\./);
  });
});

describe('Settings → Sandboxes: requested resources strip', () => {
  const GIB = 1024 ** 3;

  it('shows requested CPU, Memory and Disk usage under each running row without extra requests', async () => {
    await mount();

    const liveMeters = billOf(live).querySelector('.sandbox-meters')!;
    expect(text(liveMeters.querySelector('[data-resource="cpu"]'))).toBe('CPU2 cores');
    expect(text(liveMeters.querySelector('[data-resource="memory"]'))).toBe('Memory8 GB');
    expect(text(liveMeters.querySelector('[data-resource="disk"]'))).toBe('Disk1.2 / 20 GB');
    expect(liveMeters.querySelector('[data-resource="disk"]')!.classList.contains('warn')).toBe(false);
    expect(liveMeters.querySelector<HTMLElement>('.sandbox-meter-fill')!.style.width).toBe('6%');
  });

  it('marks Disk amber at >= 90% and omits the strip on starting rows (showing size inline)', async () => {
    const fullDisk = { ...live, diskUsedBytes: String(Math.round(18.4 * GIB)) };
    const starting = { ...kept, state: 'STARTING' as const, cpuMillis: 2000, memoryMiB: 8192, diskGiB: 20 };
    mockAccountPages([fullDisk, starting]);
    await mount();

    const disk = billOf(fullDisk).querySelector('[data-resource="disk"]')!;
    expect(text(disk)).toBe('Disk18.4 / 20 GB');
    expect(disk.classList.contains('warn')).toBe(true);

    expect(billOf(starting).querySelector('.sandbox-meters')).toBeNull();
    expect(text(billOf(starting).querySelector('.sandbox-account-facts'))).toContain('Starting · 2 cores · 8 GB · 20 GB disk');
  });
});

describe('Android sandboxes in Settings', () => {
  const usage = androidPayloads.usage as SandboxUsageView;

  it('shows Android profiles, core-hours and the ephemeral Stop confirmation', async () => {
    const page = androidPayloads.running.account as AccountSandboxPage;
    vi.setSystemTime(new Date(usage.asOf));
    mockAccountPages(page.items, { usage });
    vi.mocked(sandboxUsage).mockResolvedValue(usage);
    await mount();

    const row = billOf(page.items[0]);
    expect(text(row)).toContain('Android · api36-phone');
    const month = usage.months[0];
    expect(text(row)).toContain(coreHoursLine(month.sandboxes.find((share) => share.sandboxId === page.items[0].id)!.coreHours));
    const chart = container.querySelector(`[aria-label="Core-hours by day, ${monthLabel(month.month)}"]`);
    expect(chart?.querySelectorAll('.sandbox-chart-col').length).toBeGreaterThan(0);
    expect(row.querySelector('[data-resource="disk"]')).toBeNull();
    expect(offered(row)).toEqual(['Stop']);
    await click(button(row, 'Stop'));
    expect(text(popup())).toContain('It stops adding core-hours. The Android device and its data are discarded.');
    expect(text(popup())).not.toContain('30 days');
    await click(button(popup()!, 'Stop'));
    expect(stopSandbox).toHaveBeenCalledWith(page.items[0].id);

    await click(theSwitch());
    expect(text(popup())).toContain('Android devices are discarded.');
    expect(text(popup())).not.toContain('30 days');
  });

  it.each(['queued', 'purged'] as const)('keeps %s Android devices in All sandboxes without Wake or retained storage', async (state) => {
    const page = androidPayloads[state].account as AccountSandboxPage;
    vi.setSystemTime(new Date(usage.asOf));
    mockAccountPages(page.items, { usage });
    vi.mocked(sandboxUsage).mockResolvedValue(usage);
    await mount();
    await openAllSandboxes();

    for (const sandbox of page.items) {
      const row = rowOf(sandbox);
      expect(text(row)).toContain('Android · api36-phone');
      expect(text(row)).toContain(state === 'queued' ? 'Queued: waiting for room' : 'Device discarded');
      expect(text(row)).not.toMatch(/@|GB disk|Disk kept until|30 days/);
      expect(offered(row)).toEqual([]);
    }
  });
});

/**
 * Windows machines as the apiserver answered Settings' reads (src/test/sandboxWindowsPayloads.json): its active page,
 * its first page of All sandboxes and usage, served as they were, for two scenes of the same account.
 */
describe('Windows sandboxes in Settings', () => {
  type Scene = keyof Omit<typeof windowsPayloads, 'sessionId'>;
  const show = async (scene: Scene) => {
    const answered = windowsPayloads[scene];
    vi.setSystemTime(new Date(answered.usage.asOf));
    vi.mocked(listAccountSandboxesPage).mockReset().mockImplementation(async (params) =>
      (params?.scope === 'active' ? answered.active : answered.all) as AccountSandboxPage);
    vi.mocked(sandboxUsage).mockResolvedValue(answered.usage as SandboxUsageView);
    await mount();
    return (answered.all as AccountSandboxPage).items;
  };
  const byPurpose = (rows: AccountSandboxView[], purpose: string) => rows.find((row) => row.purpose === purpose)!;

  it('bills a running win11-dev machine by CPU and memory only, and its Stop says what is deleted', async () => {
    const rows = await show('runningAndQueued');
    const live = byPurpose(rows, 'Run the runner-go tests on Windows');
    const row = billOf(live);
    expect(text(row.querySelector('.sandbox-account-facts'))).toMatch(/^Windows · win11-dev · Running · (\d+h )?\d+m left · for /);
    expect(row.querySelector('[data-resource="cpu"]')).not.toBeNull();
    expect(row.querySelector('[data-resource="memory"]')).not.toBeNull();
    expect(row.querySelector('[data-resource="disk"]')).toBeNull();
    expect(offered(row)).toEqual(['Stop']);
    await click(button(row, 'Stop'));
    expect(text(popup())).toContain('It stops adding core-hours. Stopping this Windows sandbox deletes its files and installed programs.');
    expect(text(popup())).not.toMatch(/30 days|woken/);
    await click(button(popup()!, 'Stop'));
    expect(stopSandbox).toHaveBeenCalledWith(live.id);
  });

  it('lists the queued win11-dev machine under Running and pending with no share yet and no Stop', async () => {
    const rows = await show('runningAndQueued');
    const row = billOf(byPurpose(rows, 'Reproduce the installer crash on Windows 11'));
    expect(text(row.querySelector('.sandbox-account-facts'))).toMatch(/^Windows · win11-dev · Queued · position 2 · for /);
    expect(text(row.querySelector('.sandbox-bill-hours'))).toBe('0 core-hours');
    expect(offered(row)).toEqual([]);
  });

  it('shows no share for a queued sandbox that already ran this month: it adds nothing while it waits', async () => {
    const answered = windowsPayloads.runningAndQueued;
    const queued = byPurpose((answered.all as AccountSandboxPage).items, 'Reproduce the installer crash on Windows 11');
    const usage = answered.usage as SandboxUsageView;
    const [current, ...earlier] = usage.months;
    vi.setSystemTime(new Date(usage.asOf));
    vi.mocked(listAccountSandboxesPage).mockReset().mockImplementation(async (params) =>
      (params?.scope === 'active' ? answered.active : answered.all) as AccountSandboxPage);
    vi.mocked(sandboxUsage).mockResolvedValue({
      ...usage,
      months: [{ ...current, sandboxes: [...current.sandboxes, { sandboxId: queued.id, coreHours: 1.06 }] }, ...earlier],
    });
    await mount();
    const row = billOf(queued);
    expect(text(row.querySelector('.sandbox-bill-hours'))).toBe('0 core-hours');
    expect(row.querySelector<HTMLElement>('.sandbox-share > span')!.style.width).toBe('0%');
  });

  it('asks before turning sandboxes off that Windows sandboxes are discarded, not kept', async () => {
    await show('runningAndQueued');
    await click(theSwitch());
    expect(text(popup())).toBe(
      'Turn sandboxes off?2 sandboxes will stop. Windows sandboxes are discarded with their files and installed programs. '
      + 'Agents cannot create a sandbox or wake a Linux sandbox until you turn this on again.CancelTurn off',
    );
  });

  it('says Resetting for a reset and Stopping for a stop, with no Stop on either', async () => {
    const rows = await show('resettingAndStopping');
    const resetting = billOf(byPurpose(rows, 'Reproduce the installer crash on Windows 11'));
    const stopping = billOf(byPurpose(rows, 'Run the runner-go tests on Windows'));
    expect(text(resetting.querySelector('.sandbox-account-facts'))).toMatch(/^Windows · win11-dev · Resetting · for /);
    expect(text(stopping.querySelector('.sandbox-account-facts'))).toMatch(/^Windows · win11-dev · Stopping · for /);
    expect(offered(resetting)).toEqual([]);
    expect(offered(stopping)).toEqual([]);
  });

  it.each(['runningAndQueued', 'resettingAndStopping'] as const)('lists every machine of %s under All sandboxes with its profile and no disk, digest or Wake', async (scene) => {
    const rows = await show(scene);
    await openAllSandboxes();
    expect(rows).toHaveLength(4);
    for (const sandbox of rows) {
      const row = rowOf(sandbox);
      expect(text(row)).toContain(`Windows · ${sandbox.profile}`);
      expect(text(row)).not.toMatch(/@|GB disk|Disk kept until|30 days|windows/);
      expect(offered(row)).toEqual([]);
    }
    expect(text(rowOf(byPurpose(rows, 'Build the installer on Windows')))).toMatch(/Windows · win11-dev · Stopped: its time ran out · Files deleted on [A-Z][a-z]{2} \d+, \d{4}/);
    expect(text(rowOf(byPurpose(rows, 'Check the Edge WebView2 login page')))).toMatch(/Windows · win11-dev · Stopped: stopped by you · Files deleted on [A-Z][a-z]{2} \d+, \d{4}/);
    if (scene === 'runningAndQueued') {
      expect(text(rowOf(byPurpose(rows, 'Reproduce the installer crash on Windows 11')).querySelector('.sandbox-account-facts'))).toMatch(/^Windows · win11-dev · Queued: waiting for room since \d\d:\d\d$/);
    }
  });
});

describe('Settings over a payload from an apiserver before kinds', () => {
  it('still bills and lists a Linux sandbox with its image, disk and 30 days', async () => {
    const old = captured.sandboxes.map(({ kind: _kind, profile: _profile, ...row }) => row as AccountSandboxView);
    expect(old.every((row) => !('kind' in row))).toBe(true);
    mockAccountPages(old);
    vi.mocked(sandboxUsage).mockResolvedValue({ ...captured.usage, kinds: undefined });
    await mount();
    const row = billOf(live);
    expect(row.querySelector('[data-resource="disk"]')).not.toBeNull();
    await click(button(row, 'Stop'));
    expect(text(popup())).toContain('Its disk is kept for 30 days');
    await click(button(popup()!, 'Cancel'));
    await openAllSandboxes();
    expect(text(rowOf(kept).querySelector('.sandbox-account-facts'))).toMatch(/^Linux · .* · Disk kept until /);
    expect(text(rowOf(kept).querySelector('.sandbox-history-meters [data-resource="disk"]'))).toMatch(/^Disk.*GB$/);
    expect(container.textContent).not.toMatch(/Windows ·|Android ·|Files deleted/);
  });
});

describe('Settings → Sandboxes: the types of sandbox', () => {
  const tiles = () => [...container.querySelectorAll('.sandbox-type')];

  it('names the types the server has turned on under the switches and above the usage, each with its logo and what it is for', async () => {
    vi.mocked(sandboxUsage).mockResolvedValue({ ...captured.usage, kinds: ['LINUX', 'WINDOWS', 'ANDROID'] });
    await mount();
    const types = container.querySelector('.sandbox-types')!;
    expect(text(types.closest('.settings-section')!.querySelector('.settings-section-title'))).toBe('Sandbox types');
    const after = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(theSwitch(), types)).toBe(true);
    expect(after(types, container.querySelector('.sandbox-hero')!)).toBe(true);
    expect(tiles().map(text)).toEqual(['LinuxAny container image', 'WindowsInstallers and apps', 'AndroidPhone or tablet']);
    expect(tiles().map((tile) => tile.querySelector('[data-os]')!.getAttribute('data-os'))).toEqual(['linux', 'windows', 'android']);
  });

  it('names only what is on, skips a type this build does not know, and is absent from a server that does not say', async () => {
    vi.mocked(sandboxUsage).mockResolvedValue({ ...captured.usage, kinds: ['LINUX', 'PLAN9'] as never });
    await mount();
    expect(tiles().map((tile) => tile.getAttribute('data-kind'))).toEqual(['LINUX']);
    act(() => root.unmount());
    root = createRoot(container);
    vi.mocked(sandboxUsage).mockResolvedValue({ ...captured.usage, kinds: undefined });
    await mount();
    expect(tiles()).toEqual([]);
    expect(container.textContent).not.toContain('Sandbox types');
  });

  it('marks each row with its system, its state on the corner', async () => {
    await mount();
    await openAllSandboxes();
    for (const row of [billOf(live), rowOf(live)]) {
      expect(row.querySelector('.sandbox-os-mark [data-os="linux"]')).not.toBeNull();
      expect(row.querySelector('.sandbox-os-mark .sandbox-state-mark')!.getAttribute('data-state')).toBe('RUNNING');
      expect(text(row.querySelector('.sandbox-os-name'))).toBe('Linux');
    }
  });
});

describe('Settings → Sandboxes: previews switch and active previews', () => {
  it('shows Enable previews (asking before turning off) and lists active previews', async () => {
    me = previewPayloads.me as unknown as Me;
    mockAccountPages(previewPayloads.accountPage.items as unknown as AccountSandboxView[]);
    vi.mocked(exposeSandbox).mockResolvedValue(previewPayloads.exposePublic as never);
    vi.mocked(unexposeSandbox).mockResolvedValue(previewPayloads.unexposeReply as never);

    await mount();

    const previewsSwitch = container.querySelector<HTMLElement>('[role="switch"][aria-label="Enable previews"]')!;
    expect(previewsSwitch).toBeTruthy();
    expect(previewsSwitch.getAttribute('aria-checked')).toBe('true');

    // Turning off asks first via Popconfirm
    await click(previewsSwitch);
    expect(popup()?.textContent).toContain('Turn off sandbox previews?');
    await click(button(popup()!, 'Turn off'));
    expect(patches).toContainEqual({ previewsEnabled: false });

    const previewRows = [...container.querySelectorAll<HTMLElement>('.sandbox-account-preview-row')];
    expect(previewRows).toHaveLength(2);
    expect(previewRows[0].textContent).toContain('Port 3000');
    expect(previewRows[0].textContent).toContain('Only you');
    expect(previewRows[1].textContent).toContain('Port 8080');
    expect(previewRows[1].textContent).toMatch(/Public until /);

    await click(button(previewRows[0], 'Make public'));
    expect(exposeSandbox).toHaveBeenCalledWith(previewPayloads.accountPage.items[0].id, { port: 3000, visibility: 'public' });

    await click(button(previewRows[0], 'Remove'));
    expect(unexposeSandbox).toHaveBeenCalledWith(previewPayloads.accountPage.items[0].id, { port: 3000 });
  });

  it('Try again on an active preview calls expose with the port only', async () => {
    me = previewPayloads.me as unknown as Me;
    const item = previewPayloads.accountPage.items[0] as unknown as AccountSandboxView;
    const failedPreview = {
      ...item.previews![0],
      state: 'FAILED',
      filesReason: 'RUNNER_NO_ANSWER',
      failure: null,
    };
    mockAccountPages([{ ...item, previews: [failedPreview] }]);
    vi.mocked(exposeSandbox).mockResolvedValue(previewPayloads.exposeOwner as never);
    await mount();
    const previewRow = container.querySelector<HTMLElement>('.sandbox-account-preview-row')!;
    expect(previewRow.textContent).toContain('Your managed runner did not answer yet');
    await click(button(previewRow, 'Try again'));
    expect(exposeSandbox).toHaveBeenCalledWith(item.id, { port: failedPreview.port });
  });
});

/** macOS machines as the apiserver answered Settings' reads (src/test/sandboxMacosPayloads.json), in the words of
 *  docs/mocks/macos-sandbox. */
describe('macOS sandboxes in Settings', () => {
  const show = async (scene: Exclude<keyof typeof macosPayloads, 'sessionId'>) => {
    const answered = macosPayloads[scene];
    vi.setSystemTime(new Date(answered.usage.asOf));
    vi.mocked(listAccountSandboxesPage).mockReset().mockImplementation(async (params) =>
      (params?.scope === 'active' ? answered.active : answered.all) as AccountSandboxPage);
    vi.mocked(sandboxUsage).mockResolvedValue(answered.usage as SandboxUsageView);
    await mount();
    const items = [...(answered.active as AccountSandboxPage).items, ...(answered.all as AccountSandboxPage).items];
    return (state: string, stopReason: string | null = null) => items.find((row) => row.state === state && row.stopReason === stopReason)!;
  };
  const facts = (row: Element) => text(row.querySelector('.sandbox-account-facts'));

  it('bills a running and a queued one, names the type, and asks before Stop and before turning sandboxes off', async () => {
    const of = await show('runningAndQueued');
    expect([...container.querySelectorAll('.sandbox-type-name')].map((el) => el.textContent)).toEqual(['Linux', 'macOS']);
    const running = billOf(of('RUNNING'));
    expect(facts(running)).toMatch(/^macOS · macos26-dev · Running · started \d\d:\d\d · 1h 15m left · for /);
    expect(running.querySelector('[data-resource="disk"]')).toBeNull();
    const queued = billOf(of('QUEUED'));
    expect(facts(queued)).toMatch(/^macOS · macos26-dev · Queued · position 2 · for /);
    expect(offered(queued)).toEqual([]);
    await click(button(running, 'Stop'));
    expect(text(popup())).toContain('It stops adding core-hours. Stopping this macOS sandbox deletes its files and installed programs.');
    await click(button(popup()!, 'Cancel'));
    await click(theSwitch());
    expect(text(popup())).toContain('2 sandboxes will stop. macOS sandboxes are discarded with their files and installed programs. Agents cannot');
  });

  it('says Resetting for a reset and Stopping for a stop', async () => {
    const of = await show('resettingAndStopping');
    expect(facts(billOf(of('STOPPING')))).toMatch(/^macOS · macos26-dev · Resetting · for /);
    expect(facts(billOf(of('STOPPING', 'AGENT')))).toMatch(/^macOS · macos26-dev · Stopping · for /);
  });

  it('keeps discarded and failed ones in History with why, and no disk or Wake', async () => {
    const of = await show('locked');
    await openAllSandboxes();
    expect(text(rowOf(of('FAILED')))).toContain('Failed: The Mac that runs macOS sandboxes is locked. Unlock it, then create the sandbox again');
    expect(text(rowOf(of('PURGED', 'OWNER')))).toContain('Stopped: stopped by you · Files deleted on');
    expect(text(rowOf(of('PURGED')))).toContain('Stopped · Files deleted on');
    for (const row of [of('FAILED'), of('PURGED')]) expect(text(rowOf(row))).not.toMatch(/GB disk|Disk kept until|Wake/);
  });
});

/** One type at a time, over what the apiserver answered for each (src/test/sandboxTypeFilterPayloads.json, which
 *  managed-runners/sandbox-type-filter-wire.pg.spec.ts writes and holds to the server's shape). */
describe('Settings → Sandboxes: narrowed to one type', () => {
  const answers = typeFilterPayloads as unknown as {
    active: AccountSandboxPage; all: AccountSandboxPage; usage: SandboxUsageView;
    byKind: Record<SandboxKind, { active: AccountSandboxPage; all: AccountSandboxPage }>;
  };
  const tile = (kind: SandboxKind) => container.querySelector<HTMLElement>(`.sandbox-type[data-kind="${kind}"]`)!;
  const pressed = () => [...container.querySelectorAll('.sandbox-type[aria-pressed="true"]')].map((it) => it.getAttribute('data-kind'));
  const label = () => text(container.querySelector('.sandbox-hero-label'));
  const figure = () => text(container.querySelector('.sandbox-hero-figure'));
  const now = () => text(container.querySelector('.sandbox-hero-now'));
  const billed = () => [...container.querySelectorAll('.sandbox-bill-row')].map((row) => row.getAttribute('data-sandbox-id'));
  const listed = () => [...container.querySelectorAll('.sandbox-trouble-row')].map((row) => row.getAttribute('data-sandbox-id'));
  const ids = (page: AccountSandboxPage) => page.items.map((row) => row.id);
  const allTypes = () => button(container, 'Show all types');
  const show = async (usage: SandboxUsageView = answers.usage) => {
    vi.setSystemTime(new Date(answers.usage.asOf));
    vi.mocked(listAccountSandboxesPage).mockReset().mockImplementation(async (params) => {
      const of = params?.kind ? answers.byKind[params.kind] : answers;
      return params?.scope === 'active' ? of.active : of.all;
    });
    vi.mocked(sandboxUsage).mockResolvedValue(usage);
    await mount();
  };

  it('starts on every type, with nothing to clear', async () => {
    await show();
    expect(pressed()).toEqual([]);
    expect(allTypes()).toBeUndefined();
    expect(label()).toBe('December 2026 so far');
    expect(figure()).toBe('57.04core-hours');
    expect(now()).toContain('2 running now · 6 cores');
    expect(billed().sort()).toEqual(ids(answers.active).sort());
    expect(text(fold('All sandboxes'))).toBe('All sandboxes8');
  });

  it('narrows the usage, the chart, the running list and History to the picked type', async () => {
    await show();
    await click(tile('MACOS'));
    expect(pressed()).toEqual(['MACOS']);
    expect(label()).toBe('macOS · December 2026 so far');
    expect(figure()).toBe('10core-hours');
    expect(now()).toContain('1 running now · 4 cores');
    expect(container.querySelectorAll('.sandbox-chart-col').length).toBe(answers.usage.byKind!.MACOS[0].days.length);
    expect(billed()).toEqual(ids(answers.byKind.MACOS.active));
    const history = fold('All macOS sandboxes');
    expect(text(history)).toBe('All macOS sandboxes4');
    await click(history);
    expect(listed()).toEqual(ids(answers.byKind.MACOS.all));
    expect(listAccountSandboxesPage).toHaveBeenCalledWith(expect.objectContaining({ kind: 'MACOS', cursor: null }));
  });

  it('moves from one type to another, and clears by the same tile or by Show all types', async () => {
    await show();
    await click(tile('MACOS'));
    await click(tile('LINUX'));
    expect(pressed()).toEqual(['LINUX']);
    expect(figure()).toBe('46.24core-hours');
    expect(text(fold('All Linux sandboxes'))).toBe('All Linux sandboxes3');
    await click(tile('LINUX'));
    expect(pressed()).toEqual([]);
    expect(figure()).toBe('57.04core-hours');
    expect(allTypes()).toBeUndefined();
    await click(tile('WINDOWS'));
    await click(allTypes());
    expect(pressed()).toEqual([]);
    expect(label()).toBe('December 2026 so far');
    expect(text(fold('All sandboxes'))).toBe('All sandboxes8');
  });

  it('says a type with none has none', async () => {
    await show();
    await click(tile('ANDROID'));
    expect(figure()).toBe('0core-hours');
    expect([...container.querySelectorAll('.settings-empty')].map(text)).toEqual([
      'No Android sandbox is running or starting.', 'No Android sandbox yet.',
    ]);
  });

  it('keeps an earlier month while the type changes', async () => {
    await show();
    await click(container.querySelector('[aria-label="Previous month"]'));
    expect(figure()).toBe('10core-hours');
    await click(tile('MACOS'));
    expect(label()).toBe('macOS · November 2026');
    expect(figure()).toBe('0core-hours');
  });

  it('shows Active previews for every type and for Linux only', async () => {
    me = previewPayloads.me as unknown as Me;
    await show();
    const previews = () => [...container.querySelectorAll('.settings-section-title')].some((it) => text(it) === 'Active previews');
    expect(previews()).toBe(true);
    for (const [kind, has] of [['LINUX', true], ['MACOS', false], ['WINDOWS', false], ['ANDROID', false]] as const) {
      await click(tile(kind));
      expect([kind, previews()]).toEqual([kind, has]);
    }
  });

  it('still asks about every sandbox when the switch goes off', async () => {
    await show();
    await click(tile('ANDROID'));
    await click(theSwitch());
    expect(text(popup())).toContain('2 sandboxes will stop.');
  });

  it('only informs on an apiserver that cannot narrow to a type', async () => {
    await show({ ...answers.usage, byKind: undefined });
    expect([...container.querySelectorAll('.sandbox-type')]).toHaveLength(4);
    expect(container.querySelector('button.sandbox-type, .sandbox-type[aria-pressed]')).toBeNull();
    await click(tile('MACOS'));
    expect(label()).toBe('December 2026 so far');
    expect(vi.mocked(listAccountSandboxesPage).mock.calls.every(([params]) => !params?.kind)).toBe(true);
  });

  it('shows no rows or count when the lists come from an apiserver that ignores the type', async () => {
    await show();
    vi.mocked(listAccountSandboxesPage).mockImplementation(async (params) => {
      if (params?.kind) throw new Error('This server cannot list one type of sandbox.');
      return params?.scope === 'active' ? answers.active : answers.all;
    });
    await click(tile('MACOS'));
    expect(text(container)).not.toMatch(/All (macOS )?sandboxes/);
    expect(text(container)).toContain("Couldn't load sandboxes.");
  });
});

describe('what an account’s plan says on Sandboxes (docs/mocks/account-billing part 4)', () => {
  const alert = () => container.querySelector('[role="alert"]');
  const withBilling = (state: keyof typeof billingStates, over: Partial<AccountBillingView> = {}) => {
    const answer = vi.mocked(api).getMockImplementation()!;
    me = { ...captured.me, billingAvailable: true };
    vi.mocked(api).mockImplementation((async (path: string, init?: never) =>
      (path === '/account/billing' ? { ...billingStates[state].view, ...over } : answer(path, init))) as never);
  };

  it('warns at 30 minutes or less, and names the kinds that lose their files', async () => {
    withBilling('low');
    await mount();
    expect(text(alert())).toBe('About 30 minutes of cloud time leftWhen it runs out, running sandboxes stop. macOS sandboxes lose their files; Linux ones keep them. An administrator of this Orbit server can add to the balance.');
    expect(alert()!.querySelector('button, a')).toBeNull();
  });

  it.each([
    [['WINDOWS', 'MACOS', 'ANDROID'], 'Windows, macOS, and Android sandboxes lose their files.'],
    [['LINUX'], 'Linux sandboxes keep their files.'],
    [[], 'When it runs out, new sandboxes wait.'],
  ] as const)('of %j running says "%s"', async (runningKinds, said) => {
    withBilling('low', { runningKinds: [...runningKinds] });
    await mount();
    expect(text(alert())).toContain(said);
    expect(text(alert()).includes('lose')).toBe(said.includes('lose'));
  });

  it('says that nothing is left', async () => {
    withBilling('empty');
    await mount();
    expect(text(alert())).toBe('No money left for extra usage. 2 sandboxes are waiting.An administrator of this Orbit server can add to the balance. Included core-hours come back on Feb 14.');
  });

  it('says that a sandbox is held because the plan has not started, and not that it waits for room', async () => {
    withBilling('teamNotStarted');
    const held = { ...live, id: 'held-1', state: 'QUEUED', queuePosition: null, hold: 'PLAN_NOT_STARTED', message: 'Sandbox held-1 is held.' } as AccountSandboxView;
    mockAccountPages([held]);
    await mount();
    expect(text(alert())).toContain("This team's plan has not started.");
    expect(text(billOf(held))).toContain('Held: the plan has not started');
    expect(text(container.querySelector('.sandbox-hero-now'))).toBe('Nothing running now · 1 held');
    expect(text(container)).not.toMatch(/waiting for room/i);
  });

  it('says that the plan has ended, for a team that had one', async () => {
    withBilling('teamEnded');
    const held = { ...live, id: 'held-1', state: 'QUEUED', queuePosition: null, hold: 'PLAN_NOT_STARTED', planEnded: true, message: 'Sandbox held-1 is held.' } as AccountSandboxView;
    mockAccountPages([held]);
    await mount();
    expect(text(alert())).toContain("This team's plan has ended.");
    expect(text(billOf(held))).toContain('Held: the plan has ended');
    expect(text(container)).not.toContain('not started');
  });

  it('asks for no billing and says nothing of it on a server without billing', async () => {
    await mount();
    expect(alert()).toBeNull();
    expect(vi.mocked(api).mock.calls.map(([path]) => path)).not.toContain('/account/billing');
  });
});
