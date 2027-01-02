// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountBillingView, BillingEntryView } from '@orbit/shared';
import states from '../../test/billingStates.json';
import { acme, button, clear, drawIn, ME, MEI, member, OWN, press, text, VIV } from '../../test/teamAccount';
import type { Account } from '../../lib/accounts';

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  api: vi.fn(),
  tokenUserId: () => ME,
}));
const { api, ApiError } = await import('../../api');
const { BillingSettingsPage } = await import('./BillingPage');
const { noBalanceYet } = await import('./billing');

/** Each state of docs/mocks/account-billing that can be, as the server answers it. The capture draws the same ones. */
const STATES = states as unknown as Record<keyof typeof states, { view: AccountBillingView; entries: BillingEntryView[] }>;

let view: AccountBillingView;
let pages: Record<string, { entries: BillingEntryView[]; nextBefore: string | null }>;
let refusal: Error | null;
let sandboxesAvailable: boolean;
const asked = () => vi.mocked(api).mock.calls.map(([path]) => path);

beforeEach(() => {
  refusal = null;
  sandboxesAvailable = true;
  vi.mocked(api).mockReset().mockImplementation((async (path: string) => {
    if (path === '/users/me') return { id: ME, billingAvailable: true, sandboxesAvailable };
    if (path === '/account/billing') {
      if (refusal) throw refusal;
      return view;
    }
    if (path.startsWith('/account/billing/entries')) return pages[path.split('before=')[1] ?? ''];
    if (path === '/account/members') return { members: [member(MEI, 'Mei Chen', 'OWNER'), member(VIV, 'Sam Ortiz', 'OWNER'), member(ME, 'Hailong', 'MEMBER')], invites: [] };
    throw new Error(`unexpected ${path}`);
  }) as never);
});
afterEach(clear);

const draw = async (state: keyof typeof states, account: Account = OWN) => {
  view = STATES[state].view;
  pages = { '': { entries: STATES[state].entries, nextBefore: null } };
  await drawIn(account, account === OWN ? [OWN] : [OWN, account], <BillingSettingsPage />);
};
const sections = () => [...document.querySelectorAll('.settings-section')].map((each) => each.querySelector('h2')!.textContent);
const section = (title: string) => [...document.querySelectorAll('.settings-section')].find((each) => each.querySelector('h2')!.textContent === title)?.textContent ?? '';
const history = () => [...document.querySelectorAll('.billing-entry')].map((entry) => [...entry.children].map((cell) => cell.textContent));
const notice = () => document.querySelector('[role="alert"]')?.textContent ?? null;
const figure = () => document.querySelector('.billing-figure')?.textContent;
/** Everything on the page that can be pressed: nothing can be bought or changed yet. */
const controls = () => [...document.querySelectorAll('button, a, input, [role="switch"]')].map((each) => each.getAttribute('href') ?? each.textContent);

describe('Settings → Billing', () => {
  it('Pro in yuan, with extra usage', async () => {
    await draw('proYuan');
    expect(text()).toContain('Pro¥99 a month. Renews on Feb 14.');
    expect(sections()).toEqual(['Balance', 'Core-hours', 'History']);
    expect(figure()).toBe('¥75.00');
    expect(section('Balance')).toContain('All of it is for extra usage, about 375 core-hours');
    expect(section('Balance')).toContain('An administrator of this Orbit server can add to the balance.');
    expect(section('Balance')).toContain('Cap on extra usageNone. Extra usage stops when its money runs out.');
    expect(section('Core-hours')).toContain('Jan 14 to Feb 14 (UTC)');
    expect(section('Core-hours')).toContain('130 core-hours used');
    expect(section('Core-hours')).toContain('100 included in Pro30 extra at ¥0.20 each: ¥6.00');
    expect(history()).toEqual([
      ['Jan 26', 'Extra usage18 core-hours', '−¥3.60'],
      ['Jan 25', 'Extra usage12 core-hours', '−¥2.40'],
      ['Jan 20', 'Free amount addedWelcome amount', '+¥81.00'],
    ]);
    expect(notice()).toBeNull();
    expect(controls()).toEqual(['/settings/sandboxes']);
  });

  it('Pro in dollars, with a cap that is shown and cannot be changed', async () => {
    await draw('proDollarsCap');
    expect(text()).toContain('$15 a month. Renews on Feb 14.');
    expect(figure()).toBe('$8.80');
    expect(section('Balance')).toContain('about 220 core-hours');
    expect(section('Balance')).toContain('Cap on extra usage$5.00 a period. $1.20 used. An administrator of this Orbit server sets it.');
    expect(section('Core-hours')).toContain('30 extra at $0.04 each: $1.20');
    expect(controls()).toEqual(['/settings/sandboxes']);
  });

  it('Free without a balance: a zero, what it would pay for, and the history', async () => {
    await draw('free');
    expect(sections()).toEqual(['Balance', 'Core-hours', 'History']);
    expect(text()).toContain('Free10 core-hours a month for cloud sandboxes and apps. The balance pays for more.');
    expect(section('Balance')).toBe("Balance$0.00It pays for sandboxes and apps once the month's included core-hours are used, at $0.04 a core-hour."
      + 'An administrator of this Orbit server can add to the balance.');
    expect(section('History')).toContain('Nothing has changed the balance yet.');
    expect(section('Core-hours')).toContain('Jan 1 to Feb 1 (UTC)');
    expect(section('Core-hours')).toContain('7.4 of 10 core-hours used');
  });

  it('an account without a currency sees the zero in the one the homepage shows on that domain', async () => {
    const { default: homePage } = await import('../HomePage.tsx?raw');
    expect(homePage).toContain("isOrbitdWorkHost(window.location.hostname) ? 'CNY' : 'USD'");
    for (const host of ['orbitd.work', 'www.orbitd.work']) {
      expect(noBalanceYet(host)).toMatchObject({ currency: 'CNY', coreHourPrice: 0.2, available: 0 });
    }
    for (const host of ['orbitd.io', 'sub.orbitd.work', 'orbit.example.com', 'localhost']) expect(noBalanceYet(host)).toMatchObject({ currency: 'USD', coreHourPrice: 0.04, available: 0 });
    expect(noBalanceYet()).toEqual(noBalanceYet(window.location.hostname));
  });

  it('Free with a balance, before any of it is used', async () => {
    await draw('freeBalance');
    expect(section('Balance')).toBe("Balance$5.00All of it is for extra usage, about 125 core-hoursIt pays for sandboxes and apps once the month's included core-hours are used, at $0.04 a core-hour."
      + 'An administrator of this Orbit server can add to the balance.'
      + 'Cap on extra usageNone. Extra usage stops when its money runs out. An administrator of this Orbit server sets it.');
    expect(section('Core-hours')).toContain('7.4 of 10 core-hours used');
    expect(history()).toEqual([['Jan 12', 'Free amount addedWelcome amount', '+$5.00']]);
  });

  it('Free with extra usage charged to its balance', async () => {
    await draw('freeExtra');
    expect(figure()).toBe('$4.04');
    expect(section('Core-hours')).toContain('34 core-hours used10 included in Free24 extra at $0.04 each: $0.96');
    expect(section('Core-hours')).not.toContain('not charged');
    expect(history().map(([, , amount]) => amount)).toEqual(['−$0.64', '−$0.32', '+$5.00']);
  });

  it('what was used before there was a balance has no cost and is not owed', async () => {
    await draw('freeOver');
    expect(figure()).toBe('$0.00');
    expect(section('Core-hours')).toContain('41.3 core-hours used10 included in Free31.3 beyond that, not charged');
    expect(section('Core-hours')).not.toMatch(/[$¥]|extra/);
    await clear();
    await draw('freeEarlier');
    expect(figure()).toBe('¥16.00');
    expect(section('Core-hours')).toContain('61.3 core-hours used10 included in Free31.3 beyond that, not charged20 extra at ¥0.20 each: ¥4.00');
  });

  it('Free with nothing left', async () => {
    await draw('freeEmpty');
    expect(notice()).toBe('No money left for extra usage. 1 sandbox is waiting.An administrator of this Orbit server can add to the balance. Included core-hours come back on Feb 1.');
    expect(section('Balance')).toContain('Nothing is left for extra usage');
  });

  it('a balance of a team without a plan is only kept', async () => {
    view = { ...STATES.teamEnded.view, money: { ...STATES.teamEnded.view.money!, currency: 'CNY', available: 12.5 } };
    pages = { '': { entries: [], nextBefore: null } };
    await drawIn(acme('OWNER'), [OWN, acme('OWNER')], <BillingSettingsPage />);
    expect(section('Balance')).toBe('Balance¥12.50Extra usage needs a paid plan. The balance stays.');
  });

  it('a team, as an owner sees it', async () => {
    await draw('teamOwner', acme('OWNER'));
    expect(text()).toContain('Team3 seats at $20: $60 a month. Renews on Feb 14.');
    expect(figure()).toBe('$41.60');
    expect(section('Balance')).toContain('about 1,040 core-hours');
    expect(section('Core-hours')).toContain('600 included, shared by the team210 extra at $0.04 each: $8.40');
    expect(history().map(([, , amount]) => amount)).toEqual(['−$8.40', '+$50.00']);
    expect(text()).not.toContain('Owners see');
  });

  it('a team, as a member sees it: hours and no amount of money', async () => {
    await draw('teamMember', acme('MEMBER'));
    expect(sections()).toEqual(['Core-hours']);
    expect(text()).toContain('Team3 seats. Renews on Feb 14.');
    expect(section('Core-hours')).toContain('810 core-hours used');
    expect(section('Core-hours')).toContain('210 extraOwners see the balance and its history: Mei Chen, Sam Ortiz.');
    expect(text()).not.toMatch(/[$¥]/);
    expect(asked()).not.toContain('/account/billing/entries');
  });

  it('fewer seats, or a plan that ends, say from when', async () => {
    view = { ...STATES.teamMember.view, nextSeats: 2 };
    await drawIn(acme('MEMBER'), [OWN, acme('MEMBER')], <BillingSettingsPage />);
    expect(text()).toContain('3 seats. Renews on Feb 14. 2 seats from Feb 14.');
    await clear();
    view = { ...STATES.teamMember.view, renews: false };
    await drawIn(acme('MEMBER'), [OWN, acme('MEMBER')], <BillingSettingsPage />);
    expect(text()).toContain('3 seats. Ends on Feb 14.');
  });

  it('a team whose plan has not started', async () => {
    await draw('teamNotStarted', acme('OWNER'));
    expect(notice()).toBe("This team's plan has not started. 2 sandboxes are waiting.New sandboxes wait until an administrator of this Orbit server starts it.");
    expect(text()).toContain('No plan');
    expect(sections()).toEqual([]);
    expect(controls()).toEqual([]);
  });

  it('a team whose plan was ended, as an owner and as a member see it', async () => {
    const said = "This team's plan has ended. 2 sandboxes are waiting.New sandboxes wait until an administrator of this Orbit server starts a new one.";
    await draw('teamEnded', acme('OWNER'));
    expect(notice()).toBe(said);
    expect(text()).toContain('No plan');
    expect(text()).not.toContain('not started');
    await clear();
    const { money: _, ...seen } = STATES.teamEnded.view;
    view = seen;
    await drawIn(acme('MEMBER'), [OWN, acme('MEMBER')], <BillingSettingsPage />);
    expect(notice()).toBe(said);
    expect(text()).not.toMatch(/[$¥]/);
  });

  it('nothing left', async () => {
    await draw('empty');
    expect(notice()).toBe('No money left for extra usage. 2 sandboxes are waiting.An administrator of this Orbit server can add to the balance. Included core-hours come back on Feb 14.');
    expect(figure()).toBe('¥0.00');
    expect(section('Balance')).toContain('Nothing is left for extra usage');
    expect(text().match(/can add to the balance/g)).toHaveLength(1);
  });

  it('leaves the 30-minute warning to Sandboxes, and says below why one waits', async () => {
    view = { ...STATES.low.view, held: [{ reason: 'RUNNING', sandboxes: 1 }] };
    pages = { '': { entries: [], nextBefore: null } };
    await drawIn(OWN, [OWN], <BillingSettingsPage />);
    expect(notice()).toBeNull();
    expect(section('Core-hours')).toContain('1 sandbox is waiting: the plan runs no more at once.');
  });

  it('more was used than paid for, and a charge given back', async () => {
    view = { ...STATES.proYuan.view, money: { ...STATES.proYuan.view.money!, available: -1.2 } };
    pages = { '': { entries: [{ ...STATES.proYuan.entries[0], amount: 0.4, coreHours: -2 }], nextBefore: null } };
    await drawIn(OWN, [OWN], <BillingSettingsPage />);
    expect(figure()).toBe('−¥1.20');
    expect(history()).toEqual([['Jan 26', 'Extra usage corrected2 core-hours', '+¥0.40']]);
  });

  it('shows older entries when asked', async () => {
    view = STATES.proYuan.view;
    const [first, second] = STATES.proYuan.entries;
    pages = { '': { entries: [first], nextBefore: 'e1' }, e1: { entries: [second], nextBefore: null } };
    await drawIn(OWN, [OWN], <BillingSettingsPage />);
    await press(button('Show more'));
    expect(history().map(([day]) => day)).toEqual(['Jan 26', 'Jan 25']);
    expect(button('Show more')).toBeUndefined();
  });

  it('links to no Sandboxes page on a server without one, and can be tried again when it did not load', async () => {
    sandboxesAvailable = false;
    await draw('free');
    expect(controls()).toEqual([]);
    await clear();
    refusal = new ApiError('The server is away', 503);
    await draw('free');
    expect(text()).toContain("Couldn't load billingThe server is away");
    refusal = null;
    await press(button('Try again'));
    expect(sections()).toEqual(['Balance', 'Core-hours', 'History']);
  });
});
