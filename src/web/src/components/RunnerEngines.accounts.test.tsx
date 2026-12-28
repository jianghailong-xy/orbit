// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PlanUsage, RunnerEngineAccount, RunnerEngineHealth } from '@orbit/shared';
import { tildePath } from './RunnerEngines';
import { EngineRows } from './RunnerEngines.test-rows';
import { clickRunnerMenuItem, openAccountGroups, runnerMenuItem } from './RunnerEngines.test-helpers';
import type { Runner } from './TasksSidePanel';
import { hoverTooltip } from '../test/tooltipHover';

/**
 * More than one Codex account on one runner, on the Providers page.
 *
 * Mounted into a real DOM so every claim is about a row: which rows exist, which one holds which
 * status tag, and — pressed through to the mocked `api()` — which account a row's button signs in.
 * A row's button that signed in the wrong account would look exactly right in a static render.
 */

vi.mock('../api', () => ({ api: vi.fn() }));
const { api } = await import('../api');
const apiMock = vi.mocked(api);

// = uuidToBase62('019fc086-c7c7-7c92-8215-778ad8a6280a'): the Manage link encodes it, and a
// placeholder would fail the render rather than an assertion.
const RUNNER_ID = '33zx0JhRhJo8rd25d3qAM';

const DEFAULT: RunnerEngineAccount = {
  id: 'default',
  home: '/root/.codex',
  codexHome: '/root/.codex',
  auth: 'yes',
  fingerprintPrefix: 'cxa1_9f3a41c7',
};
const WORK: RunnerEngineAccount = {
  id: '3fa91c2e',
  name: 'Work',
  home: '/root/.orbit/codex-accounts/3fa91c2e',
  codexHome: '/root/.orbit/codex-accounts/3fa91c2e',
  auth: 'no',
};

const health = (over: Partial<RunnerEngineHealth>): RunnerEngineHealth => ({
  engine: 'claude',
  installed: true,
  auth: 'yes',
  ...over,
});

// Default's 5h window: the runner's usage probe reads Default, so this is Default's quota.
const CODEX_USAGE = {
  provider: 'codex',
  primary: { utilization: 62, windowDurationMins: 300 },
} as PlanUsage;

const runner = (codex: Partial<RunnerEngineHealth>, over: Partial<Runner> = {}): Runner => ({
  id: RUNNER_ID,
  name: 'wikova',
  online: true,
  planUsage: CODEX_USAGE,
  engines: [
    health({ engine: 'claude', version: '2.0.44' }),
    health({ engine: 'codex', version: '0.156.0', ...codex }),
    health({ engine: 'kimi', version: '0.41.0' }),
  ],
  ...over,
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;

// Tells React this is a test that drives updates through act(), so it flushes them there.
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  vi.unstubAllGlobals();
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  apiMock.mockReset();
  localStorage.clear();
});

/** Mount these runners' engine rows, their accounts open, the way a user who opened them sees them. */
function mount(runners: Runner[], blocks: unknown[] = []) {
  openAccountGroups(runners);
  apiMock.mockImplementation(async (path: string, options?: { method?: string }) => {
    if (path === '/runners') return runners;
    if (path === '/account-health') return { blocks };
    if (path.endsWith('/login') && (options?.method ?? 'GET') === 'GET') {
      return { status: null, engine: null, url: null, userCode: null, message: null, account: null };
    }
    return { status: 'pending', engine: 'codex', url: null, userCode: null, message: null };
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(['runners'], runners);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <MemoryRouter initialEntries={['/providers']}>
        <QueryClientProvider client={qc}>
          <EngineRows />
        </QueryClientProvider>
      </MemoryRouter>,
    ),
  );
  return host;
}

const rows = (el: ParentNode, selector: string) => [...el.querySelectorAll<HTMLElement>(selector)];
/** What a row says of its state: the words in its status slot (a status label is text, with no role). */
const tags = (row: Element) => rows(row, '.re-status').map((status) => status.textContent?.trim()).filter(Boolean);
/** A button's words, or the name of a mark that has none (Re-sign in, Remove). */
const labelOf = (b: Element) => b.textContent?.trim() || b.getAttribute('aria-label');
const button = (el: ParentNode, label: string) => {
  const found = rows(el, 'button').find((b) => labelOf(b) === label);
  if (!found) throw new Error(`no "${label}" button in ${el.textContent}`);
  return found as HTMLButtonElement;
};
const click = async (el: HTMLElement) => {
  await act(async () => {
    el.click();
  });
};
/** The bodies POSTed to the sign-in relay, in order. */
const loginPosts = () =>
  apiMock.mock.calls
    .filter(([path, options]) => path === `/runners/${RUNNER_ID}/login` && options?.method === 'POST')
    .map(([, options]) => options?.body);

describe('a Claude account Anthropic has on hold (docs/mocks/claude-account-on-hold A2)', () => {
  const CLAUDE_DEFAULT: RunnerEngineAccount = { id: 'default', home: '/root/.claude', auth: 'yes' };
  const OTHER: RunnerEngineAccount = { id: 'b2', name: 'Other', home: '/root/.orbit/claude-accounts/b2', auth: 'yes' };
  /** Default is the one on hold. */
  const drawAccounts = async (accounts: RunnerEngineAccount[]) => {
    mount([runner({}, { engines: [health({ engine: 'claude', auth: accounts[0].auth, accounts })], planUsage: undefined })], [{
      id: 'B', runnerId: RUNNER_ID, engine: 'claude', account: 'default', scopeModel: '', kind: 'ACCOUNT_ACTION_REQUIRED',
      said: "Your account is on hold and can't use Claude Code.", trips: 1, since: '2026-12-11T09:20:00', nextTrialAt: null,
      trialRunning: false, line: '',
    }]);
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    return host!.querySelector<HTMLElement>('[data-engine="claude"]')!;
  };
  const draw = (auth: 'yes' | 'no') => drawAccounts([{ ...CLAUDE_DEFAULT, auth }]);
  const available = (head: HTMLElement) => head.querySelector('.re-meta b')?.textContent;
  const nextRows = () => [...host!.querySelectorAll('.re-acct')].filter((row) => row.querySelector('.re-chip')).map((row) => row.querySelector('.re-name')!.textContent);

  it('is not counted as available, and Next goes to the account that can run', async () => {
    const head = await drawAccounts([CLAUDE_DEFAULT, OTHER]);
    expect(available(head)).toBe('1 of 2 accounts available');
    expect(nextRows()).toEqual([expect.stringContaining('Other')]);
  });

  it('leaves nothing next when the other account is signed out, and the folded head says On hold', async () => {
    const head = await drawAccounts([CLAUDE_DEFAULT, { ...OTHER, auth: 'no' }]);
    expect(available(head)).toBe('0 of 2 accounts available');
    expect(nextRows()).toEqual([]);
    act(() => head.querySelector<HTMLElement>('.re-grp-toggle')!.click());
    expect(head.querySelector('.re-status')!.textContent).toBe('On hold');
  });

  it('reads On hold where it read Signed in', async () => {
    const row = await draw('yes');
    expect(row.querySelector('.re-status')!.textContent).toBe('On hold');
    expect(row.textContent).toContain('On hold by Anthropic');
  });

  it('still reads Signed out once its login is gone', async () => {
    expect((await draw('no')).querySelector('.re-status')!.textContent).toBe('Signed out');
  });
});

describe('a runner with two Codex accounts', () => {
  it('draws a row per account, each with its own status, under a Codex head that has none', () => {
    const page = mount([runner({ accounts: [DEFAULT, WORK] })]);

    const accounts = rows(page, '.re-acct');
    expect(accounts).toHaveLength(2);
    // One tag per account row, and they are that account's own: Work is signed out even though
    // the engine — whose `auth` is Default's answer — says signed in. Default is in with room left
    // in the one window it reported, so it can take a session.
    expect(accounts.map(tags)).toEqual([['Available'], ['Signed out']]);

    const [head] = rows(page, '.re-grp');
    expect(head).toBeDefined();
    // The head is Codex's row, and it no longer draws a status of its own: signed in or out is
    // each account's, not the engine's.
    expect(head.querySelector('.re-name')?.textContent).toBe('Codex');
    expect(tags(head)).toEqual([]);
    expect(head.querySelector('.re-quota')).toBeNull();
    // It counts the accounts that could take a session now: Work, signed out, is not one.
    expect(head.querySelector('.re-meta')?.textContent).toBe('0.156.0 · 1 of 2 accounts available');
    // Its one action; the head itself is the button that folds its accounts.
    expect(rows(head, '.re-act button').map(labelOf)).toEqual(['Add account']);

    // The other engines are untouched rows, each still with its own tag, by the CLI's own name.
    const engineRows = rows(page, '.re-row:not(.re-acct)');
    expect(engineRows.map((row) => row.querySelector('.re-name')?.textContent)).toEqual([
      'Claude Code',
      'Codex',
      'Antigravity CLI',
      'Kimi Code',
      'Grok Build',
      'DeepSeek Harness',
    ]);
    expect(tags(engineRows[0])).toEqual(['Signed in']);
    expect(tags(engineRows[3])).toEqual(['Signed in']);
  });

  it('names each account by what the user called it and where it lives, never by who it is', async () => {
    const page = mount([runner({ accounts: [DEFAULT, WORK] })]);
    const [defaultRow, workRow] = rows(page, '.re-acct');

    // Its name says it is Default. The mark says where a session nobody picked an account for
    // starts — Default here, Work being signed out.
    expect(defaultRow.querySelector('.re-name')?.textContent).toBe('DefaultNEXT');
    expect(defaultRow.querySelector('.re-chip')?.textContent).toBe('NEXT');
    expect(defaultRow.querySelector('.re-meta')?.textContent).toBe('~/.codex · account cxa1_9f3a41c7…');
    const meta = defaultRow.querySelector('.re-meta')!;
    Object.defineProperty(meta, 'clientWidth', { value: 200, configurable: true });
    Object.defineProperty(meta, 'scrollWidth', { value: 500, configurable: true });
    expect(await hoverTooltip(meta)).toBe('/root/.codex');

    expect(workRow.querySelector('.re-name')?.textContent).toBe('Work');
    expect(workRow.querySelector('.re-chip')).toBeNull();
    // No fingerprint read for Work yet: the line says where it lives and nothing it doesn't know.
    expect(workRow.querySelector('.re-meta')?.textContent).toBe('~/.orbit/codex-accounts/3fa91c2e');
    // Each account hangs off the head on its rail.
    expect(rows(page, '.re-acct .re-rail')).toHaveLength(2);
  });

  it("puts Default's quota on Default's row and on no other", () => {
    const page = mount([runner({ accounts: [DEFAULT, { ...WORK, auth: 'yes' }] })]);
    const [defaultRow, workRow] = rows(page, '.re-acct');

    expect(defaultRow.querySelector('.re-quota')?.textContent).toBe('5h limit62%');
    // The usage probe reads Default. Showing its limit on Work would be one account's quota
    // passed off as another's.
    expect(workRow.querySelector('.re-quota')?.textContent).toBe('No quota reported');
  });

  it('draws each account its own quota bar from its own report', () => {
    // The runner reads every account in its own CODEX_HOME: Default's windows are the Codex
    // snapshot's own, Work's sit under its id.
    const WORK_USAGE = { provider: 'codex', primary: { utilization: 8, windowDurationMins: 300 } } as const;
    const bar = (row: Element) => row.querySelector<HTMLElement>('.runner-util-fill')?.style.width;
    for (const planUsage of [
      { ...CODEX_USAGE, accounts: { [WORK.id]: WORK_USAGE } },
      // Beside a Claude snapshot, as a runner with both runtimes nests them.
      {
        claude: { provider: 'claude', fiveHour: { utilization: 38 } },
        codex: { ...CODEX_USAGE, accounts: { [WORK.id]: WORK_USAGE } },
      },
    ] as PlanUsage[]) {
      const page = mount([runner({ accounts: [DEFAULT, { ...WORK, auth: 'yes' }] }, { planUsage })]);
      const [defaultRow, workRow] = rows(page, '.re-acct');

      expect(defaultRow.querySelector('.re-quota')?.textContent).toBe('5h limit62%');
      expect(bar(defaultRow)).toBe('62%');
      expect(workRow.querySelector('.re-quota')?.textContent).toBe('5h limit8%');
      expect(bar(workRow)).toBe('8%');
      // The group's head speaks for neither account.
      expect(rows(page, '.re-grp')[0].querySelector('.re-quota')).toBeNull();
      act(() => root?.unmount());
      host?.remove();
      root = host = null;
    }
  });

  it("shows no quota on Default when only Work has been read, and none for a signed-out account", () => {
    const WORK_USAGE = { provider: 'codex', primary: { utilization: 8, windowDurationMins: 300 } } as const;
    // A report that holds nothing of Default's: the runner has read Work, and not Default yet.
    const onlyWork = { provider: 'codex', accounts: { [WORK.id]: WORK_USAGE } } as PlanUsage;
    let page = mount([runner({ accounts: [DEFAULT, { ...WORK, auth: 'yes' }] }, { planUsage: onlyWork })]);
    let [defaultRow, workRow] = rows(page, '.re-acct');
    expect(defaultRow.querySelector('.re-quota')?.textContent).toBe('No quota reported');
    expect(workRow.querySelector('.re-quota')?.textContent).toBe('5h limit8%');
    act(() => root?.unmount());
    host?.remove();
    root = host = null;

    // Work signed out since its last read: its old numbers are not shown as if they still applied.
    page = mount([runner({ accounts: [DEFAULT, WORK] }, { planUsage: { ...CODEX_USAGE, accounts: { [WORK.id]: WORK_USAGE } } as PlanUsage })]);
    [defaultRow, workRow] = rows(page, '.re-acct');
    expect(defaultRow.querySelector('.re-quota')?.textContent).toBe('5h limit62%');
    expect(workRow.querySelector('.re-quota')?.textContent).toBe('Sign in to see quota');
  });

  it("signs in the account whose row was pressed, and only that one", async () => {
    const page = mount([runner({ accounts: [DEFAULT, WORK] })]);

    await click(button(rows(page, '.re-acct')[1], 'Sign in'));
    // The row's press starts it: there is no second button to press.
    await vi.waitFor(() => expect(loginPosts()).toEqual([{ engine: 'codex', account: '3fa91c2e' }]));
  });

  it("starts an account's panel where its name does, clear of the tree's rail", () => {
    // jsdom computes no layout, so the sheet is where this is held: the rail (.re-rail) is painted
    // over the row, and a panel spanning the row's full width had the tree's line running through
    // its padding, against its first button. The 38px is `.re-acct .re-id`'s own padding.
    const css = readFileSync(
      [resolve(process.cwd(), 'src/index.css'), resolve(process.cwd(), 'src/web/src/index.css')].find(existsSync)!,
      'utf8',
    );
    expect(css).toMatch(/\.re-acct > \.re-panel \{\s*margin-left: 38px;\s*\}/);
  });

  it('re-signs in Default by name, not as whatever the runner defaults to', async () => {
    const page = mount([runner({ accounts: [DEFAULT, WORK] })]);

    await clickRunnerMenuItem(rows(page, '.re-acct')[0], 'Re-sign in');
    // The row's press starts it: there is no second button to press.
    await vi.waitFor(() => expect(loginPosts()).toEqual([{ engine: 'codex', account: 'default' }]));
  });

  it('adds an account the moment Add account is pressed, under a name it picks, and never under none', async () => {
    const page = mount([runner({ accounts: [DEFAULT, WORK] })]);

    await click(button(rows(page, '.re-grp')[0], 'Add account'));
    // Default and Work are the machine's first two accounts, so this one is its third.
    const input = page.querySelector<HTMLInputElement>('.re-add input')!;
    expect(input.value).toBe('Account 3');
    expect(loginPosts()).toEqual([{ engine: 'codex', accountName: 'Account 3' }]);
    // The panel's pending words are the POST's ANSWER being drawn, not the press: the button's own
    // "Starting…" comes from the mutation's local state and is already up, and under load the read
    // lands between the two — the merge check red here on workstation-gpu was "expected
    // '…Only a label for this page…Starting…Cancel…' to contain 'Starting sign-in on the runner…'".
    await vi.waitFor(() => expect(page.textContent).toContain('Starting sign-in on the runner…'));

    // Cancelled, the panel offers the sign-in again — under whatever name is typed, and not under a
    // blank one, which would read as no account at all: the runner's own login.
    const answer = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, options?: { method?: string }) =>
      path.endsWith('/login') && options?.method === 'DELETE'
        ? { status: null, engine: null, url: null, userCode: null, message: null, account: null }
        : answer(path, options),
    );
    await click(button(page, 'Cancel'));
    const type = async (value: string) =>
      act(async () => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        set.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await type('  ');
    // The same wait one answer later: the idle panel the Cancel's DELETE brings back is drawn from
    // its response, and until it lands the sign-in button is not on the page at all.
    await vi.waitFor(() => expect(button(page, 'Sign in to Codex').disabled).toBe(true));
    await type('  Personal ');
    await click(button(page, 'Sign in to Codex'));
    expect(loginPosts()).toEqual([
      { engine: 'codex', accountName: 'Account 3' },
      { engine: 'codex', accountName: 'Personal' },
    ]);
  });

});

describe('a runner with one Codex account', () => {
  it('draws no account rows, and the Codex row keeps its own status', () => {
    for (const codex of [
      // A runner that lists its accounts, and has only Default.
      { accounts: [DEFAULT] },
      // An older runner, which reports no accounts at all.
      {},
    ]) {
      const page = mount([runner(codex)]);

      expect(rows(page, '.re-acct')).toHaveLength(0);
      expect(rows(page, '.re-grp')).toHaveLength(0);
      const codexRow = rows(page, '.re-row').find((row) => row.querySelector('.re-name')?.textContent === 'Codex')!;
      expect(tags(codexRow)).toEqual(['Available']);
      expect(codexRow.querySelector('.re-meta')?.textContent).toBe('0.156.0');
      // Not the group's: it is how one account gets to two, so the Codex row holds it too.
      expect(button(codexRow, 'Add account')).toBeTruthy();
      expect(codexRow.textContent).not.toContain('DEFAULT');
      act(() => root?.unmount());
      host?.remove();
      root = host = null;
    }
  });

  it("signs in the runner's own login from the Codex row, exactly as before accounts", async () => {
    const page = mount([runner({ accounts: [DEFAULT] })]);
    const codexRow = rows(page, '.re-row').find((row) => row.querySelector('.re-name')?.textContent === 'Codex')!;

    await clickRunnerMenuItem(codexRow, 'Re-sign in');
    // The row's press starts it: there is no second button to press.
    await vi.waitFor(() => expect(loginPosts()).toEqual([{ engine: 'codex' }]));
  });
});

describe('where an account lives, as a terminal would spell it', () => {
  it("abbreviates the machine's home directory and leaves every other path whole", () => {
    expect(tildePath('/root/.codex')).toBe('~/.codex');
    expect(tildePath('/home/ada/.orbit/codex-accounts/3fa91c2e')).toBe('~/.orbit/codex-accounts/3fa91c2e');
    expect(tildePath('/Users/ada/.codex')).toBe('~/.codex');
    expect(tildePath('/srv/codex')).toBe('/srv/codex');
    expect(tildePath('/rootless/.codex')).toBe('/rootless/.codex');
  });
});

describe('a sign-in check that got no answer', () => {
  const UNKNOWN_DEFAULT: RunnerEngineAccount = { ...DEFAULT, auth: 'unknown' };
  const UNKNOWN_WORK: RunnerEngineAccount = { ...WORK, auth: 'unknown' };

  it('names the failed check rather than calling the accounts signed out, and keeps Sign in out of the rows', async () => {
    const page = mount([runner({ accounts: [UNKNOWN_DEFAULT, UNKNOWN_WORK] })]);
    const accounts = rows(page, '.re-acct');
    expect(accounts.map(tags)).toEqual([['Couldn’t check'], ['Couldn’t check']]);
    // No reading at all — not a zero, and not the windows of a login that may have gone.
    expect(accounts.map((row) => row.querySelector('.re-quota')?.textContent)).toEqual(['No reading', 'No reading']);
    // Signing in is not the fix for a timeout: the rows offer only More, where the action waits for
    // the case the login really is gone.
    expect(accounts.flatMap((row) => rows(row, '.re-act button').map(labelOf))).toEqual([
      'More actions',
      'More actions',
    ]);
    expect((await runnerMenuItem(accounts[0], 'Sign in')).textContent?.trim()).toBe('Sign in');

    const [head] = rows(page, '.re-grp');
    expect(head.querySelector('.re-meta')?.textContent).toBe('0.156.0 · couldn’t check 2 accounts');
    expect(head.querySelector('.re-dup')?.textContent).toBe(
      'The runner didn’t answer the sign-in check this time. It tries again every 5 minutes; sessions can still start.',
    );

    // Folded, the head carries the same fact — a fold must not hide a check that got no answer.
    await click(head.querySelector<HTMLButtonElement>('.re-grp-toggle')!);
    expect(tags(head)).toEqual(['2 couldn’t be checked']);
    expect(head.querySelector('.re-dup')).toBeNull();
  });

  it('keeps the count of what is known, and names the rest after it', () => {
    const page = mount([runner({ accounts: [DEFAULT, UNKNOWN_WORK] })]);
    const [head] = rows(page, '.re-grp');
    expect(head.querySelector('.re-meta')?.textContent).toBe(
      '0.156.0 · 1 of 2 accounts available · 1 couldn’t be checked',
    );
    // The account whose answer is known keeps its state; the other says only that it could not be checked.
    expect(rows(page, '.re-acct').map(tags)).toEqual([['Available'], ['Couldn’t check']]);
  });
});
