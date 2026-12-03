// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountSandboxView, SandboxEventView, SandboxUsageView } from '@orbit/shared';
import payloads from '../../test/sandboxSettingsPayloads.json';
import { coreHoursLine, historyTime, monthLabel } from '../../lib/sandboxRows';
import type { Me } from '../../lib/queries';

/**
 * Settings → Sandboxes over the answers of a real apiserver: `src/test/sandboxSettingsPayloads.json` is what
 * `GET /users/me`, `GET /sandboxes/account`, `GET /sandboxes/usage`, `GET /sandboxes/:id/history` and
 * `PATCH /users/me/preferences` answered for an account with five sandboxes the real lifecycle made (apiserver
 * managed-runners/sandbox-settings-wire.pg.spec.ts writes it and holds it to the server's shape): two running for two
 * sessions, one stopped by its TTL in the owner's terminal, one that failed before it ran, and one deleted by the
 * 30-day clock after a stop, a wake and a second stop.
 */
vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  api: vi.fn(),
  listAccountSandboxes: vi.fn(),
  sandboxUsage: vi.fn(),
  sandboxHistory: vi.fn(),
  stopSandbox: vi.fn(),
  deleteSandbox: vi.fn(),
}));
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
const { api, listAccountSandboxes, sandboxUsage, sandboxHistory, stopSandbox, deleteSandbox } = await import('../../api');
const { SandboxesSettingsPage } = await import('./SandboxesPage');

const captured = payloads as unknown as {
  me: Me;
  sandboxes: AccountSandboxView[];
  history: Record<string, SandboxEventView[]>;
  usage: SandboxUsageView;
  turnedOff: Me;
  sandboxesStopping: AccountSandboxView[];
  sandboxesOff: AccountSandboxView[];
  historyOff: Record<string, SandboxEventView[]>;
  usageOff: SandboxUsageView;
  turnedOn: Me;
  emptyUsage: SandboxUsageView;
};
const byPurpose = (rows: AccountSandboxView[], purpose: string) => rows.find((row) => row.purpose === purpose)!;
const live = byPurpose(captured.sandboxes, 'Run the apiserver pg specs for the canary fix');
const other = byPurpose(captured.sandboxes, 'Build the web client');
const kept = byPurpose(captured.sandboxes, 'Try the release build on Ubuntu 24.04');
const failed = byPurpose(captured.sandboxes, 'Load the fixture database');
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
const rowOf = (sandbox: AccountSandboxView) => container.querySelector<HTMLElement>(`.sandbox-account-row[data-sandbox-id="${sandbox.id}"]`)!;
const text = (el: Element | null | undefined) => el?.textContent ?? '';
const button = (within: Element, label: string) => [...within.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label);
const click = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await settle();
};
const popup = () => document.body.querySelector<HTMLElement>('.orbit-popconfirm');
const theSwitch = () => container.querySelector<HTMLElement>('[role="switch"]')!;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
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
      me = init.body?.sandboxesEnabled === false ? captured.turnedOff : captured.turnedOn;
      return me;
    }
    throw new Error(`unexpected request ${path}`);
  }) as typeof api);
  vi.mocked(listAccountSandboxes).mockReset().mockResolvedValue(captured.sandboxes);
  vi.mocked(sandboxUsage).mockReset().mockResolvedValue(captured.usage);
  vi.mocked(sandboxHistory).mockReset().mockImplementation(async (id: string) => captured.history[id]);
  vi.mocked(stopSandbox).mockReset().mockResolvedValue(captured.sandboxesStopping[0]);
  vi.mocked(deleteSandbox).mockReset().mockResolvedValue(captured.sandboxesStopping[0]);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('Settings → Sandboxes: every sandbox of the account', () => {
  it('lists every sandbox, the deleted one included, newest first, by its purpose', async () => {
    await mount();
    const names = [...container.querySelectorAll('.sandbox-account-name')].map(text);
    expect(names).toEqual(captured.sandboxes.map((row) => row.purpose));
    expect(names).toHaveLength(5);
    expect(names[names.length - 1]).toBe(purged.purpose);
  });

  it('says each one\'s image in its short form, its state, its disk and its core-hours', async () => {
    await mount();
    expect(text(rowOf(live).querySelector('.sandbox-account-state'))).toBe('Running');
    expect(text(rowOf(live).querySelector('.sandbox-account-image'))).toMatch(/^orbit-sandbox @[0-9a-f]{12}$/);
    expect(text(rowOf(live).querySelector('.sandbox-account-facts'))).toContain(' · 1.2 GB of 10 GB · ');
    const total = captured.usage.sandboxes.find((row) => row.sandboxId === live.id)!.coreHours;
    expect(text(rowOf(live).querySelector('.sandbox-account-facts'))).toContain(` · ${coreHoursLine(total)} · `);
    expect(text(rowOf(live).querySelector('.sandbox-account-facts'))).toMatch(/ · \dh \d+m left$/);

    expect(text(rowOf(other).querySelector('.sandbox-account-image'))).toMatch(/^web-builder:2 @[0-9a-f]{12}$/);
    expect(text(rowOf(kept).querySelector('.sandbox-account-state'))).toBe('Stopped: its time ran out');
    expect(text(rowOf(kept).querySelector('.sandbox-account-image'))).toMatch(/^ubuntu:24\.04 @/);
    expect(text(rowOf(kept).querySelector('.sandbox-account-facts'))).toContain(' · 50 MB of 5 GB · 1.5 core-hours · Disk kept until ');
    expect(text(rowOf(kept).querySelector('.sandbox-account-facts'))).not.toContain('Deleted on');
    expect(text(rowOf(failed).querySelector('.sandbox-account-state'))).toBe('Failed');
    expect(text(rowOf(failed).querySelector('.sandbox-account-facts'))).toContain(' · 0 core-hours');
  });

  it('keeps a deleted sandbox, with when and why its storage went, and nothing to press but its history', async () => {
    await mount();
    const row = rowOf(purged);
    expect(row.dataset.sandboxState).toBe('PURGED');
    expect(text(row.querySelector('.sandbox-account-state'))).toBe('Deleted');
    const day = new Date(purged.purgedAt!).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    expect(text(row.querySelector('.sandbox-account-facts'))).toBe(`postgres:17 @${purged.imageDigest!.slice(7, 19)} · 10 GB disk · 2.5 core-hours · Deleted on ${day}: 30 days after its last stop`);
    expect([...row.querySelectorAll('button')].map(text)).toEqual(['History']);
  });

  it('links the session each one runs for by its title, and says the owner\'s own terminal', async () => {
    await mount();
    const link = rowOf(live).querySelector<HTMLAnchorElement>('.sandbox-account-session a')!;
    expect(text(link)).toBe('Fix the flaky migration test');
    expect(link.getAttribute('href')).toBe(`/sessions/${live.runsForSessionId}`);
    expect(text(rowOf(other).querySelector('.sandbox-account-session'))).toBe('Runs for Build the web client in a sandbox');
    expect(text(rowOf(kept).querySelector('.sandbox-account-session'))).toBe('Runs for your own terminal');
    expect(rowOf(kept).querySelector('.sandbox-account-session a')).toBeNull();
  });

  it('offers Stop on a running one and Delete on every one that is kept, as the session panel does', async () => {
    await mount();
    const offered = (sandbox: AccountSandboxView) => [...rowOf(sandbox).querySelectorAll('button')].map(text);
    expect(offered(live)).toEqual(['History', 'Stop', 'Delete']);
    expect(offered(kept)).toEqual(['History', 'Delete']);
    expect(offered(failed)).toEqual(['History', 'Delete']);

    await click(button(rowOf(live), 'Stop'));
    expect(text(popup())).toContain('Its disk is kept for 30 days');
    await click(button(popup()!, 'Stop'));
    expect(stopSandbox).toHaveBeenCalledWith(live.id);
    expect(vi.mocked(listAccountSandboxes).mock.calls.length).toBeGreaterThan(1);

    await click(button(rowOf(kept), 'Delete'));
    expect(text(popup())).toContain('Delete this sandbox (ubuntu:24.04)?');
    expect(text(popup())).toContain('It cannot be undone.');
    await click(button(popup()!, 'Delete'));
    expect(deleteSandbox).toHaveBeenCalledWith(kept.id);
  });
});

describe('Settings → Sandboxes: a sandbox\'s history', () => {
  const lines = (sandbox: AccountSandboxView) =>
    [...rowOf(sandbox).querySelectorAll('.sandbox-history-line')].map((line) => [
      line.querySelector('time')?.getAttribute('datetime'),
      text(line.querySelector('time')),
      text(line.querySelector('.sandbox-history-what')),
    ]);

  it('is read when the row is opened, and says every line in order with its date', async () => {
    await mount();
    expect(sandboxHistory).not.toHaveBeenCalled();
    expect(rowOf(purged).querySelector('.sandbox-history')).toBeNull();
    await click(button(rowOf(purged), 'History'));
    expect(sandboxHistory).toHaveBeenCalledWith(purged.id);
    const events = captured.history[purged.id];
    expect(lines(purged)).toEqual([
      [events[0].at, historyTime(events[0].at), 'Created by Fix the flaky migration test'],
      [events[1].at, historyTime(events[1].at), 'Stopped: stopped by an agent'],
      [events[2].at, historyTime(events[2].at), 'Woken for Fix the flaky migration test'],
      [events[3].at, historyTime(events[3].at), 'Stopped: idle for 15 minutes'],
      [events[4].at, historyTime(events[4].at), 'Deleted: 30 days after its last stop'],
    ]);
    const session = rowOf(purged).querySelector<HTMLAnchorElement>('.sandbox-history-what a')!;
    expect(session.getAttribute('href')).toBe(`/sessions/${events[0].sessionId}`);

    await click(button(rowOf(purged), 'Hide history'));
    expect(rowOf(purged).querySelector('.sandbox-history')).toBeNull();
  });

  it('says a stop by its TTL, a failure in the server\'s words, and no session for the owner\'s terminal', async () => {
    await mount();
    await click(button(rowOf(kept), 'History'));
    expect(lines(kept).map((line) => line[2])).toEqual(['Created', 'Stopped: its time ran out']);
    await click(button(rowOf(failed), 'History'));
    const said = lines(failed).map((line) => line[2]);
    expect(said[0]).toBe('Created by Build the web client in a sandbox');
    expect(said[1]).toBe(`Failed: ${captured.history[failed.id][1].detail}`);
    expect(said[1]).toMatch(/before it first ran/);
  });
});

describe('Settings → Sandboxes: usage', () => {
  it('shows core-hours per calendar month, this month first, with the account\'s total and each sandbox\'s share', async () => {
    await mount();
    const months = [...container.querySelectorAll<HTMLElement>('.sandbox-usage-month')];
    expect(months.map((month) => month.dataset.usageMonth)).toEqual(captured.usage.months.map((month) => month.month));
    expect(months.length).toBeGreaterThanOrEqual(2);
    expect(text(months[0].querySelector('.settings-row-title'))).toBe(`${monthLabel(captured.usage.months[0].month)} (this month)`);
    months.forEach((month, index) => {
      const answered = captured.usage.months[index];
      expect(text(month.querySelector('.sandbox-usage-total'))).toBe(coreHoursLine(answered.coreHours));
      expect([...month.querySelectorAll('.sandbox-usage-share')].map((share) => [...share.querySelectorAll('span')].map(text))).toEqual(
        answered.sandboxes.map((share) => [captured.sandboxes.find((row) => row.id === share.sandboxId)!.purpose, coreHoursLine(share.coreHours)]),
      );
    });
    // The month two months back holds the deleted sandbox's one core for two and a half hours, and nothing else.
    const oldest = months[months.length - 1];
    expect(text(oldest.querySelector('.settings-row-title'))).toBe(monthLabel(captured.usage.months[captured.usage.months.length - 1].month));
    expect(text(oldest.querySelector('.sandbox-usage-total'))).toBe('2.5 core-hours');
    expect(text(oldest.querySelector('.sandbox-usage-name'))).toBe(purged.purpose);
  });

  it('shows the current month at zero for an account that has used none', async () => {
    vi.mocked(listAccountSandboxes).mockResolvedValue([]);
    vi.mocked(sandboxUsage).mockResolvedValue(captured.emptyUsage);
    await mount();
    const months = [...container.querySelectorAll<HTMLElement>('.sandbox-usage-month')];
    expect(months).toHaveLength(1);
    expect(text(months[0].querySelector('.sandbox-usage-total'))).toBe('0 core-hours');
    expect(text(container.querySelector('.settings-empty'))).toBe('No sandbox yet. An agent creates one when a check needs it.');
  });
});

describe('Settings → Sandboxes: the account\'s switch', () => {
  it('is on for an account that never wrote it', async () => {
    await mount();
    expect('sandboxesEnabled' in (captured.me.preferences ?? {})).toBe(false);
    expect(theSwitch().getAttribute('aria-checked')).toBe('true');
    expect(text(container.querySelector('[data-setting-anchor="sandboxesEnabled"] .settings-row-title'))).toBe('Sandboxes');
    expect(text(container.querySelector('[data-setting-anchor="sandboxesEnabled"] .settings-row-description'))).toBe(
      'Agents can create and wake Orbit Cloud sandboxes for this account. Turning this off stops every running sandbox; each keeps its disk for 30 days.',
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
    vi.mocked(listAccountSandboxes).mockResolvedValue(captured.sandboxesOff);
    vi.mocked(sandboxUsage).mockResolvedValue(captured.usageOff);
    await click(button(popup()!, 'Turn off'));
    expect(patches).toEqual([{ sandboxesEnabled: false }]);
    expect(theSwitch().getAttribute('aria-checked')).toBe('false');
    expect(popup()).toBeNull();
    for (const sandbox of [live, other]) {
      expect(text(rowOf(sandbox).querySelector('.sandbox-account-state'))).toBe('Stopped: turned off in Settings');
      expect([...rowOf(sandbox).querySelectorAll('button')].map(text)).toEqual(['History', 'Delete']);
      expect(text(rowOf(sandbox).querySelector('.sandbox-account-facts'))).toContain(' · Disk kept until ');
    }
    // One stopped earlier keeps its own reason.
    expect(text(rowOf(kept).querySelector('.sandbox-account-state'))).toBe('Stopped: its time ran out');

    vi.mocked(sandboxHistory).mockImplementation(async (id: string) => captured.historyOff[id]);
    await click(button(rowOf(live), 'History'));
    expect([...rowOf(live).querySelectorAll('.sandbox-history-what')].map(text)).toEqual([
      'Created by Fix the flaky migration test',
      'Stopped: turned off in Settings',
    ]);
  });

  it('shows a sandbox on its way down as Stopping until the list reads it stopped', async () => {
    vi.mocked(listAccountSandboxes).mockResolvedValue(captured.sandboxesStopping);
    await mount();
    expect(text(rowOf(live).querySelector('.sandbox-account-state'))).toBe('Stopping');
    expect(button(rowOf(live), 'Stop')).toBeUndefined();
  });

  it('turns on without asking, and says nothing will stop when none runs', async () => {
    me = captured.turnedOff;
    vi.mocked(listAccountSandboxes).mockResolvedValue(captured.sandboxesOff);
    await mount();
    expect(theSwitch().getAttribute('aria-checked')).toBe('false');
    await click(theSwitch());
    expect(popup()).toBeNull();
    expect(patches).toEqual([{ sandboxesEnabled: true }]);
    expect(theSwitch().getAttribute('aria-checked')).toBe('true');
    // Turning it on woke nothing: the list is as it was, and turning it off again has nothing to stop.
    expect(text(rowOf(live).querySelector('.sandbox-account-state'))).toBe('Stopped: turned off in Settings');
    await click(theSwitch());
    expect(text(popup()!.querySelector('.orbit-popconfirm-description'))).toBe(
      'No sandbox is running. Agents cannot create or wake a sandbox until you turn this on again.',
    );
  });
});
