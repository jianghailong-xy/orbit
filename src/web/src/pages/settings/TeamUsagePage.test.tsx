// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acme, button, clear, drawIn, ME, MEI, OWN, press, text, VIV } from '../../test/teamAccount';
import type { TeamMemberUse, TeamUsage, TeamUse } from '../../lib/teamAccount';

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  api: vi.fn(),
  tokenUserId: () => ME,
}));
const { api, ApiError } = await import('../../api');
const { TeamUsagePage } = await import('./TeamUsagePage');

const GIB = 1024 ** 3;
const use = (sandboxCoreHours = 0, driveWrittenBytes = 0, costUsd = 0, tokens = 0): TeamUse => ({
  sandboxCoreHours,
  driveWrittenBytes,
  llm: { inputTokens: tokens, outputTokens: tokens, cacheCreationInputTokens: tokens, cacheReadInputTokens: tokens, costUsd },
});
const member = (userId: string, name: string, role: TeamMemberUse['role'], used: TeamUse, sandboxCoreHoursCap: number | null = null): TeamMemberUse =>
  ({ userId, name, email: `${name.toLowerCase()}@acme.test`, role, sandboxCoreHoursCap, ...used });
const ALLOWANCES = { sandboxCoreHours: 600, driveBytes: 3 * 1024 * GIB, cloudMachines: 3, runningSandboxes: 6 };
const NOW = { runningSandboxes: 2, cloudMachines: 1, driveUsedBytes: 1.5 * 1024 * GIB };

/** What the server answers for a month, besides fields this page does not draw. */
const december = (): TeamUsage => ({
  month: '2026-12',
  allowances: ALLOWANCES,
  totals: { ...use(412.5, 21 * GIB, 172.15, 1_000_000), ...NOW },
  members: [
    member(ME, 'Hailong', 'OWNER', use(214.25, 18.4 * GIB, 96.12, 500_000)),
    member(MEI, 'Mei', 'ADMIN', use(150.75, 0, 61.4, 250_000), 200),
    member(VIV, 'Viv', 'VIEWER', use()),
    member('01a2a127-0000-724b-8a6b-69bf916991ae', 'Ana', null, use(40, 2.6 * GIB, 12, 200_000)),
  ],
  unattributed: use(7.5, 0, 2.63, 50_000),
});
const empty = (month: string): TeamUsage => ({
  month,
  allowances: ALLOWANCES,
  totals: { ...use(), ...NOW },
  members: [member(ME, 'Hailong', 'OWNER', use()), member(VIV, 'Viv', 'VIEWER', use())],
  unattributed: use(),
});

let answer: (month: string) => TeamUsage | Promise<never>;
const asked = () => vi.mocked(api).mock.calls.map(([path]) => path);
const rows = () => [...document.querySelectorAll('tbody tr, tfoot tr')].map((row) => [...row.querySelectorAll('.team-usage-who, th:not(:has(.team-usage-who)), td')].map((cell) => cell.textContent));
const meters = () => [...document.querySelectorAll('.machine-meter')].map((meter) => [
  ...[...meter.querySelectorAll('.settings-row-title, .settings-row-description, .machine-meter-value')].map((part) => part.textContent),
  meter.querySelector<HTMLElement>('.machine-meter-bar > span')?.style.width,
]);

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T12:00:00Z') });
  answer = (month) => (month === '2026-12' ? december() : empty(month));
  vi.mocked(api).mockReset().mockImplementation((async (path: string) => {
    const month = /^\/account\/usage\?month=(\d{4}-\d{2})$/.exec(path)?.[1];
    if (!month) throw new Error(`unexpected ${path}`);
    return answer(month);
  }) as never);
});
afterEach(async () => {
  await clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const draw = (role: Parameters<typeof acme>[0]) => drawIn(acme(role), [OWN, acme(role)], <TeamUsagePage />);

describe("a team's usage", () => {
  it('shows an owner what the team shares and what each member used, as the server counted it', async () => {
    await draw('OWNER');
    expect(asked()).toEqual(['/account/usage?month=2026-12']);
    expect(meters()).toEqual([
      ['Sandbox core-hours', 'December 2026 so far', '412.5 of 600', '68.75%'],
      ['Sandboxes running', 'Now', '2 of 6', expect.stringMatching(/^33\.3/)],
      ['Cloud Machines', 'Now', '1 of 3', expect.stringMatching(/^33\.3/)],
      ['Orbit Drive', 'Stored now', '1.5 TiB of 3 TiB', '50%'],
    ]);
    expect(rows()).toEqual([
      ['HailongYou', '214.25', '18.4 GiB', '$96.122M tokens'],
      ['Meimei@acme.test', '150.75limit 200', '0 B', '$61.401M tokens'],
      ['Vivviv@acme.test', '0', '0 B', '$0.000 tokens'],
      ['AnaLeft the team', '40', '2.6 GiB', '$12.00800k tokens'],
      ['Not tied to a member', '7.5', '0 B', '$2.63200k tokens'],
      ['Whole team', '412.5', '21 GiB', '$172.154M tokens'],
    ]);
  });

  it('reads another month, says so when nobody used anything in it, and goes no later than this one', async () => {
    await draw('OWNER');
    expect(button('Next month')!.disabled).toBe(true);
    await press(button('Previous month'));
    expect(asked()).toEqual(['/account/usage?month=2026-12', '/account/usage?month=2026-11']);
    expect(text()).toContain('Nobody used anything in November 2026.');
    expect(document.querySelector('table')).toBeNull();
    expect(meters()[0]).toEqual(['Sandbox core-hours', 'November 2026, against what the team shares today', '0 of 600', '0%']);
    await press(button('Next month'));
    expect(button('Next month')!.disabled).toBe(true);
    expect(rows()).toHaveLength(6);
  });

  it('marks a pool that is over its allowance, and draws no bar for a Drive with no limit', async () => {
    answer = () => ({ ...december(), allowances: { ...ALLOWANCES, sandboxCoreHours: 400, driveBytes: null } });
    await draw('OWNER');
    expect(meters()[0].slice(2)).toEqual(['412.5 of 400', '100%']);
    expect(document.querySelectorAll('.machine-meter-bar.warn')).toHaveLength(1);
    expect(meters()[3]).toEqual(['Orbit Drive', 'Stored now, no limit', '1.5 TiB', undefined]);
  });

  it.each([
    ['a plan', ALLOWANCES, {}, '1 of 3', " so far. Billing shows the team's core-hours by billing period.", ". Billing shows the team's core-hours by billing period."],
    ['no plan now', { sandboxCoreHours: 0, driveBytes: 0, cloudMachines: 0, runningSandboxes: 0 }, null, '1 of 0', ' so far', ''],
  ])("holds no month's core-hours against a billing period's, with billing on and %s", async (_, allowances, period, machines, thisMonth, lastMonth) => {
    answer = (month) => ({ ...(month === '2026-12' ? december() : empty(month)), allowances, billing: { period } });
    await draw('OWNER');
    expect(meters()[0]).toEqual(['Sandbox core-hours', `December 2026${thisMonth}`, '412.5', undefined]);
    expect(meters()[2][2]).toBe(machines);
    await press(button('Previous month'));
    expect(meters()[0]).toEqual(['Sandbox core-hours', `November 2026${lastMonth}`, '0', undefined]);
  });

  it("says the server's words when it cannot be read, and reads it again", async () => {
    answer = () => Promise.reject(new ApiError('The database is restarting', 503));
    await draw('OWNER');
    expect(text()).toContain("Couldn't load the usageThe database is restarting");
    expect(document.querySelector('table')).toBeNull();
    answer = december;
    await press(button('Retry'));
    expect(rows()).toHaveLength(6);
  });

  it.each(['ADMIN', 'MEMBER', 'VIEWER'] as const)('asks nothing for %s, and says whose it is', async (role) => {
    await draw(role);
    expect(text()).toBe('UsageOnly an owner of Acme can see its usage.');
    expect(asked()).toEqual([]);
  });

  it('is no page in a personal account', async () => {
    await drawIn(OWN, [OWN, acme('OWNER')], <TeamUsagePage />);
    expect(text()).toBe('');
    expect(asked()).toEqual([]);
  });

  it('draws no title of work, even if an answer carried one', async () => {
    answer = () => {
      const usage = december();
      const extra = { sessions: [{ title: 'Private: salary review' }], title: 'Private: salary review' };
      return { ...usage, ...extra, members: usage.members.map((each) => ({ ...each, ...extra })) };
    };
    await draw('OWNER');
    expect(rows()).toHaveLength(6);
    expect(text()).not.toContain('salary review');
  });
});
